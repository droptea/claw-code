import { promises as fs } from "node:fs";
import path from "node:path";
import {
  randomBytes,
  createHash,
  timingSafeEqual,
  createDecipheriv,
} from "node:crypto";
import { atomicWrite } from "./store.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const equal = (a, b) => {
  const x = Buffer.from(a || ""),
    y = Buffer.from(b || "");
  return x.length === y.length && timingSafeEqual(x, y);
};
function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .filter(Boolean)
      .map((s) => {
        const i = s.indexOf("=");
        return [s.slice(0, i).trim(), s.slice(i + 1)];
      }),
  );
}
function localPath(value) {
  return typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/[\\\r\n\x00]/.test(value)
    ? value
    : "/";
}
function cookie(name, value, { secure, maxAge, path = "/" }) {
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAge))}${secure ? "; Secure" : ""}`;
}
const tokenErrors = {
  invalid_client: "KEMI 客户端配置无效，请联系工作台管理员。",
  invalid_grant: "授权码已失效，请重新登录。",
  invalid_request: "KEMI 授权参数无效，请重新登录。",
};

export class KemiAuth {
  constructor(
    config,
    {
      directory,
      fetcher = fetch,
      now = () => Date.now(),
      allowHTTP = false,
    } = {},
  ) {
    this.config = config;
    this.directory = directory;
    this.fetcher = fetcher;
    this.now = now;
    this.allowHTTP = allowHTTP;
    this.transactions = new Map();
    this.sessions = {};
    this.access = { accounts: [] };
    this.writes = Promise.resolve();
    this.binding = Promise.resolve();
    const callback = new URL(config.redirectURI);
    this.origin = callback.origin;
    this.callbackPath = callback.pathname;
    this.secure = callback.protocol === "https:";
    if (
      (!this.secure || new URL(config.issuer).protocol !== "https:") &&
      !allowHTTP
    )
      throw new Error("KEMI 登录的生产地址必须使用 HTTPS");
    if (
      callback.search ||
      callback.hash ||
      callback.username ||
      callback.password
    )
      throw new Error("KEMI 回调地址不允许包含查询参数、片段或凭据");
  }
  async init() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const [key, file] of [
      ["sessions", "kemi-sessions.json"],
      ["access", "kemi-access.json"],
    ]) {
      try {
        this[key] = JSON.parse(
          await fs.readFile(path.join(this.directory, file), "utf8"),
        );
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    if (!this.access.accounts?.length) {
      const file = path.join(this.directory, "kemi-first-login.txt");
      let exists = true;
      try {
        await fs.access(file);
      } catch {
        exists = false;
      }
      if (!this.access.setupDigest || !exists) {
        const setup = randomBytes(32).toString("base64url");
        this.access.setupDigest = digest(setup);
        await atomicWrite(
          path.join(this.directory, "kemi-access.json"),
          this.access,
        );
        await fs.writeFile(
          file,
          `首次绑定 KEMI 账号（仅限工作台所有者）：\n${this.origin}/#setup=${setup}\n\n打开此链接，在 KEMI 完成登录后，该账号将成为工作台所有者。链接仅能用于首次绑定。\n`,
          { mode: 0o600 },
        );
      }
    }
    await this.persistSessions();
    return this;
  }
  publicInfo(req) {
    return {
      mode: "kemi",
      setupRequired: !this.access.accounts.length,
      loginURL: "/oauth/login",
      user: this.currentUser(req),
    };
  }
  currentUser(req) {
    const raw = cookies(req).agent_kemi_session;
    if (!raw) return null;
    const record = this.sessions[digest(raw)];
    return record &&
      record.expiresAt > this.now() &&
      this.permitted(record.user)
      ? record.user
      : null;
  }
  permitted(user) {
    return this.access.accounts.some(
      (a) => a.issuer === user.issuer && a.sub === user.sub,
    );
  }
  persistSessions() {
    for (const [key, value] of Object.entries(this.sessions))
      if (value.expiresAt <= this.now()) delete this.sessions[key];
    this.writes = this.writes
      .catch(() => {})
      .then(() =>
        atomicWrite(
          path.join(this.directory, "kemi-sessions.json"),
          this.sessions,
        ),
      );
    return this.writes;
  }
  async metadata() {
    if (this.discovery && this.discoveryUntil > this.now())
      return this.discovery;
    if (!this.discoveryPromise)
      this.discoveryPromise = (async () => {
        const metadata = await this.jsonRequest(
          `${this.config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
        );
        if (metadata.issuer !== this.config.issuer)
          throw new Error("KEMI 发现文档 issuer 不匹配");
        for (const field of [
          "authorization_endpoint",
          "token_endpoint",
          "userinfo_endpoint",
        ]) {
          const endpoint = new URL(metadata[field]);
          if (
            endpoint.origin !== new URL(this.config.issuer).origin ||
            (!this.allowHTTP && endpoint.protocol !== "https:")
          )
            throw new Error("KEMI 发现文档包含未授权端点");
        }
        this.discovery = metadata;
        this.discoveryUntil = this.now() + 3600000;
        return metadata;
      })().finally(() => {
        this.discoveryPromise = null;
      });
    return this.discoveryPromise;
  }
  async jsonRequest(url, options = {}) {
    let response;
    try {
      response = await this.fetcher(url, {
        ...options,
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
    } catch {
      throw new Error("暂时无法连接 KEMI 账号服务，请稍后重试。");
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error("KEMI 账号服务返回了无效响应。");
    }
    if (!response.ok)
      throw new Error(
        tokenErrors[data.error] ||
          `KEMI 账号服务请求失败（HTTP ${response.status}）。`,
      );
    return data;
  }
  async begin({ setupToken, next = "/" } = {}) {
    let setupDigest;
    if (!this.access.accounts.length) {
      if (
        typeof setupToken !== "string" ||
        setupToken.length > 200 ||
        !equal(digest(setupToken), this.access.setupDigest)
      )
        throw new Error("工作台尚未绑定账号，请使用管理员的首次绑定链接。");
      setupDigest = this.access.setupDigest;
    } else if (setupToken)
      throw new Error("工作台已经完成绑定，请使用普通 KEMI 登录。");
    const metadata = await this.metadata();
    for (const [key, value] of this.transactions)
      if (value.expiresAt <= this.now()) this.transactions.delete(key);
    if (this.transactions.size >= 1000)
      throw new Error("登录请求过多，请稍后重试。");
    const state = randomBytes(32).toString("base64url"),
      browser = randomBytes(32).toString("base64url"),
      verifier = randomBytes(32).toString("base64url");
    const supportsPKCE =
      metadata.code_challenge_methods_supported?.includes("S256");
    this.transactions.set(state, {
      browserDigest: digest(browser),
      verifier: supportsPKCE ? verifier : null,
      setupDigest,
      next: localPath(next),
      expiresAt: this.now() + 600000,
    });
    const url = new URL(metadata.authorization_endpoint);
    for (const [name, value] of Object.entries({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectURI,
      response_type: "code",
      scope: "openid profile",
      state,
    }))
      url.searchParams.set(name, value);
    if (supportsPKCE) {
      url.searchParams.set(
        "code_challenge",
        createHash("sha256").update(verifier).digest("base64url"),
      );
      url.searchParams.set("code_challenge_method", "S256");
    }
    return {
      url: url.href,
      cookie: cookie("agent_oauth_" + state.slice(0, 16), browser, {
        secure: this.secure,
        maxAge: 600,
        path: this.callbackPath,
      }),
    };
  }
  async complete(req, params) {
    const state = params.get("state");
    if (!state || state.length > 200)
      throw new Error("登录 state 缺失，请重新登录。");
    const transaction = this.transactions.get(state);
    const browser = cookies(req)["agent_oauth_" + state.slice(0, 16)];
    if (
      !transaction ||
      transaction.expiresAt <= this.now() ||
      !browser ||
      !equal(digest(browser), transaction.browserDigest)
    )
      throw new Error("登录状态已失效或与浏览器不匹配，请重新登录。");
    // Consume before network I/O: a callback and authorization code may never be replayed.
    this.transactions.delete(state);
    if (params.has("error")) throw new Error("KEMI 授权未完成，请重新登录。");
    const code = params.get("code");
    if (!code || code.length > 4096) throw new Error("授权码缺失或无效。");
    const metadata = await this.metadata();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.redirectURI,
    });
    if (transaction.verifier) body.set("code_verifier", transaction.verifier);
    const token = await this.jsonRequest(metadata.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    return this.acceptToken(token, {
      setupDigest: transaction.setupDigest,
      next: transaction.next,
      clearCookie: cookie("agent_oauth_" + state.slice(0, 16), "", {
        secure: this.secure,
        maxAge: 0,
        path: this.callbackPath,
      }),
    });
  }
  async acceptToken(token, { setupDigest, next = "/", clearCookie } = {}) {
    if (
      typeof token.access_token !== "string" ||
      token.token_type?.toLowerCase() !== "bearer" ||
      !Number.isFinite(token.expires_in) ||
      token.expires_in <= 0
    )
      throw new Error("KEMI 换票结果不完整，请重新登录。");
    const metadata = await this.metadata();
    const profile = await this.jsonRequest(metadata.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    if (
      typeof profile.sub !== "string" ||
      !profile.sub ||
      profile.sub.length > 200
    )
      throw new Error("KEMI 用户信息缺少有效 sub。");
    if (token.user?.sub && String(token.user.sub) !== profile.sub)
      throw new Error("KEMI 换票身份与用户信息不一致。");
    const user = {
      issuer: this.config.issuer,
      sub: profile.sub,
      name: String(
        profile.nickname ||
          profile.name ||
          profile.preferred_username ||
          profile.username ||
          "KEMI 用户",
      ).slice(0, 100),
      username: String(
        profile.username || profile.preferred_username || "",
      ).slice(0, 100),
    };
    if (setupDigest) {
      this.binding = this.binding
        .catch(() => {})
        .then(async () => {
          if (
            this.access.accounts.length ||
            !equal(this.access.setupDigest, setupDigest)
          )
            throw new Error("首次绑定链接已失效。");
          this.access = {
            accounts: [
              {
                issuer: user.issuer,
                sub: user.sub,
                name: user.name,
                role: "owner",
              },
            ],
          };
          await atomicWrite(
            path.join(this.directory, "kemi-access.json"),
            this.access,
          );
          await fs.rm(path.join(this.directory, "kemi-first-login.txt"), {
            force: true,
          });
        });
      await this.binding;
    }
    if (!this.permitted(user))
      throw new Error("该 KEMI 账号未获此私人工作台授权，请联系工作台所有者。");
    const raw = randomBytes(32).toString("base64url"),
      lifetime = Math.min(token.expires_in, 7 * 86400);
    this.sessions[digest(raw)] = {
      user,
      expiresAt: this.now() + lifetime * 1000,
    };
    await this.persistSessions();
    return {
      user,
      next: localPath(next),
      cookies: [
        cookie("agent_kemi_session", raw, {
          secure: this.secure,
          maxAge: lifetime,
        }),
        ...(clearCookie ? [clearCookie] : []),
      ],
    };
  }
  async sso(ticket, next) {
    if (!this.access.accounts.length)
      throw new Error("请先完成工作台所有者绑定。");
    if (typeof ticket !== "string" || !ticket || ticket.length > 4096)
      throw new Error("免登 ticket 缺失或无效。");
    const metadata = await this.metadata();
    const endpoint =
      metadata.sso_exchange_endpoint ||
      this.config.issuer + "/oauth/sso-exchange";
    if (new URL(endpoint).origin !== new URL(this.config.issuer).origin)
      throw new Error("免登端点无效");
    const token = await this.jsonRequest(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    return this.acceptToken(token, { next: localPath(next) });
  }
  async logout(req) {
    const value = cookies(req).agent_kemi_session;
    if (value) delete this.sessions[digest(value)];
    await this.persistSessions();
    return cookie("agent_kemi_session", "", { secure: this.secure, maxAge: 0 });
  }
}

export async function loadKemiAuth(directory) {
  let config;
  try {
    config = JSON.parse(
      await fs.readFile(path.join(directory, "kemi-oidc.json"), "utf8"),
    );
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const encryptionKey = await fs.readFile(
    path.join(directory, "key-encryption.bin"),
  );
  const sealed = config.clientSecret;
  if (!sealed?.iv || !sealed?.tag || !sealed?.data)
    throw new Error("KEMI 服务端凭据未正确配置");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey,
    Buffer.from(sealed.iv, "hex"),
  );
  decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
  config.clientSecret = Buffer.concat([
    decipher.update(Buffer.from(sealed.data, "hex")),
    decipher.final(),
  ]).toString("utf8");
  return new KemiAuth(config, { directory }).init();
}
