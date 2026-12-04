import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promises as fs } from "node:fs";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import {
  initStore,
  getSettings,
  updateSettings,
  updatePermissions,
  listSessions,
  createSession,
  loadSession,
  saveSession,
  deleteSession,
  renameSession,
  projectRoot,
  dataRoot,
} from "./store.mjs";
import {
  AgentRun,
  closeNativeSession,
  closeAllNativeSessions,
} from "./engine.mjs";
import {
  safePath,
  ToolRegistry,
  PermissionManager,
  toolPermission,
} from "./tools.mjs";
import { loadKemiAuth } from "./kemi-auth.mjs";
import { owner } from "./owner-auth.mjs";

const runs = new Map();
const active = new Map();
const activeId = (id) => {
  const run = active.get(id);
  return run && !run.done ? run.id : null;
};
const logins = new Map();
const attempts = new Map();
let auth, kemiAuth;
const secureCompare = (a, b) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
export async function initAuth() {
  if (process.env.AGENT_AUTH_DATA) return;
  kemiAuth = await loadKemiAuth(dataRoot);
  if (kemiAuth) return;
  try {
    auth = JSON.parse(
      await fs.readFile(path.join(dataRoot, "auth.json"), "utf8"),
    );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const password = randomBytes(18).toString("base64url");
    const salt = randomBytes(16).toString("hex");
    auth = { salt, hash: scryptSync(password, salt, 32).toString("hex") };
    await fs.writeFile(path.join(dataRoot, "auth.json"), JSON.stringify(auth), {
      mode: 0o600,
    });
    await fs.writeFile(
      path.join(dataRoot, "login.txt"),
      `Agent Workbench 登录口令：\n${password}\n\n此文件仅供服务器所有者读取，请勿公开。\n`,
      { mode: 0o600 },
    );
  }
}
async function authenticated(req) {
  if (process.env.AGENT_AUTH_DATA) return !!(await owner(req));
  if (kemiAuth) return !!kemiAuth.currentUser(req);
  const cookies = Object.fromEntries(
    (req.headers.cookie || "").split(";").map((s) => s.trim().split("=")),
  );
  const session = logins.get(cookies.agent_session);
  if (session && session > Date.now()) return true;
  return false;
}
function json(res, data, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let size = 0,
    chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 3 * 1024 * 1024) throw new Error("请求超过 3MB");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new Error("请求内容不是有效 JSON");
  }
}
function checkOrigin(req) {
  if (!req.headers.origin) return true;
  try {
    const u = new URL(req.headers.origin);
    return (
      u.host === req.headers.host ||
      ["http://localhost:5173", "http://127.0.0.1:5173"].includes(u.origin)
    );
  } catch {
    return false;
  }
}
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
export async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  const url = new URL(req.url, "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (
      url.pathname === "/oauth/login" ||
      url.pathname === kemiAuth?.callbackPath ||
      url.pathname === "/kemi/sso"
    ) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      if (!kemiAuth || req.method !== "GET")
        return json(res, { error: "登录入口不可用" }, 404);
      try {
        if (url.pathname === "/oauth/login") {
          const login = await kemiAuth.begin({
            next: url.searchParams.get("next") || "/",
          });
          res.setHeader("Set-Cookie", login.cookie);
          res.writeHead(302, { Location: login.url });
          res.end();
          return;
        }
        const result =
          url.pathname === "/kemi/sso"
            ? await kemiAuth.sso(
                url.searchParams.get("ticket"),
                url.searchParams.get("next") || "/",
              )
            : await kemiAuth.complete(req, url.searchParams);
        res.setHeader("Set-Cookie", result.cookies);
        res.writeHead(302, { Location: result.next });
        res.end();
        return;
      } catch (error) {
        res.writeHead(302, {
          Location: "/?auth_error=" + encodeURIComponent(error.message),
        });
        res.end();
        return;
      }
    }
    if (parts[0] !== "api") {
      if (req.method !== "GET" && req.method !== "HEAD")
        return json(res, { error: "Method not allowed" }, 405);
      const root = path.join(projectRoot, "agent-public");
      const wanted = path.resolve(root, "." + decodeURIComponent(url.pathname));
      if (wanted !== root && !wanted.startsWith(root + path.sep))
        return json(res, { error: "Not found" }, 404);
      let file = wanted;
      try {
        if (!(await fs.stat(file)).isFile())
          file = path.join(root, "index.html");
      } catch {
        file = path.join(root, "index.html");
      }
      const data = await fs.readFile(file);
      res.writeHead(200, {
        "Content-Type": mime[path.extname(file)] || "application/octet-stream",
        "Cache-Control": file.endsWith("index.html")
          ? "no-cache"
          : "public, max-age=3600",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      });
      res.end(req.method === "HEAD" ? undefined : data);
      return;
    }
    if (!checkOrigin(req)) return json(res, { error: "请求来源不允许" }, 403);
    if (url.pathname === "/api/health")
      return json(res, {
        ok: true,
        app: "agent-workbench",
        authenticated: await authenticated(req),
        auth: process.env.AGENT_AUTH_DATA
          ? {
              mode: "kemi",
              user: await owner(req),
              loginURL:
                "/oauth/login?next=" +
                encodeURIComponent(process.env.AGENT_WEB_PATH || "/v2/"),
            }
          : kemiAuth
            ? kemiAuth.publicInfo(req)
            : { mode: "password" },
      });
    if (url.pathname === "/api/auth/setup" && req.method === "POST") {
      if (!kemiAuth) return json(res, { error: "KEMI 登录未配置" }, 404);
      const data = await body(req);
      const login = await kemiAuth.begin({ setupToken: data.token });
      res.setHeader("Set-Cookie", login.cookie);
      return json(res, { url: login.url });
    }
    if (url.pathname === "/api/login" && req.method === "POST") {
      if (kemiAuth)
        return json(
          res,
          { error: "工作台已启用 KEMI 账号登录，登录口令不再有效。" },
          410,
        );
      const ip =
        req.socket.remoteAddress === "127.0.0.1"
          ? req.headers["x-real-ip"] || req.socket.remoteAddress
          : req.socket.remoteAddress;
      const record = attempts.get(ip) || { count: 0, until: 0 };
      if (record.until > Date.now() && record.count >= 10)
        return json(res, { error: "尝试过于频繁，请十分钟后重试" }, 429);
      if (record.until <= Date.now()) {
        record.count = 0;
        record.until = Date.now() + 600000;
      }
      const data = await body(req);
      if (
        typeof data.password !== "string" ||
        data.password.length > 512 ||
        !secureCompare(
          scryptSync(data.password, auth.salt, 32).toString("hex"),
          auth.hash,
        )
      ) {
        record.count++;
        attempts.set(ip, record);
        return json(res, { error: "登录口令不正确" }, 401);
      }
      attempts.delete(ip);
      const token = randomBytes(32).toString("hex");
      logins.set(token, Date.now() + 7 * 86400000);
      const secure = req.headers["x-forwarded-proto"] === "https";
      res.setHeader(
        "Set-Cookie",
        `agent_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure ? "; Secure" : ""}`,
      );
      return json(res, { ok: true });
    }
    if (!(await authenticated(req)))
      return json(res, { error: "请先登录" }, 401);
    if (url.pathname === "/api/implementation" && req.method === "GET")
      return json(
        res,
        JSON.parse(
          await fs.readFile(
            path.join(projectRoot, "replica-status.json"),
            "utf8",
          ),
        ),
      );
    if (url.pathname === "/api/logout" && req.method === "POST") {
      if (process.env.AGENT_AUTH_DATA) {
        const response = await fetch("http://127.0.0.1:18880/api/logout", {
          method: "POST",
          headers: { cookie: req.headers.cookie || "", host: req.headers.host },
        });
        const cookie = response.headers.getSetCookie();
        if (cookie.length) res.setHeader("Set-Cookie", cookie);
        return json(res, await response.json(), response.status);
      }
      if (kemiAuth) {
        res.setHeader("Set-Cookie", await kemiAuth.logout(req));
        return json(res, { ok: true });
      }
      const token = (req.headers.cookie || "").match(
        /agent_session=([^;]+)/,
      )?.[1];
      logins.delete(token);
      res.setHeader(
        "Set-Cookie",
        "agent_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
      );
      return json(res, { ok: true });
    }
    if (url.pathname === "/api/permissions") {
      if (req.method === "GET") {
        const { permissionMode, toolPermissions } = getSettings();
        return json(res, { permissionMode, toolPermissions });
      }
      if (req.method === "PATCH") {
        const { permissionMode, toolPermissions } = await updatePermissions(
          await body(req),
        );
        for (const run of active.values()) {
          if (run.done) continue;
          run.stop();
          Object.assign(run.config, { permissionMode, toolPermissions });
          run.permission.configure(permissionMode, toolPermissions);
          run.emit({
            type: "permissions_updated",
            permissionMode,
            toolPermissions,
          });
        }
        return json(res, { permissionMode, toolPermissions });
      }
    }
    if (url.pathname === "/api/settings") {
      if (req.method === "GET") return json(res, getSettings());
      if (req.method === "PUT") {
        if (active.size)
          return json(
            res,
            { error: "请等待或停止当前任务后再修改运行配置" },
            409,
          );
        return json(res, await updateSettings(await body(req)));
      }
    }
    if (url.pathname === "/api/sessions") {
      if (req.method === "GET")
        return json(
          res,
          (await listSessions()).map((s) => ({
            ...s,
            activeRun: activeId(s.id),
          })),
        );
      if (req.method === "POST")
        return json(res, await createSession((await body(req)).title));
    }
    if (parts[1] === "sessions" && parts[2]) {
      const id = parts[2];
      if (parts.length === 3) {
        if (req.method === "GET") {
          const s = await loadSession(id);
          return json(res, { ...s, activeRun: activeId(id) });
        }
        if (req.method === "PATCH") {
          if (active.has(id))
            return json(res, { error: "任务运行中，请稍后修改" }, 409);
          return json(res, await renameSession(id, (await body(req)).title));
        }
        if (req.method === "DELETE") {
          if (active.has(id)) return json(res, { error: "请先停止任务" }, 409);
          await deleteSession(id);
          await closeNativeSession(id);
          await fs.rm(path.join(dataRoot, "native", id), {
            recursive: true,
            force: true,
          });
          return json(res, { ok: true });
        }
      }
      if (["runs", "compact"].includes(parts[3]) && req.method === "POST") {
        if (active.has(id))
          return json(res, { error: "此会话已有任务在运行" }, 409);
        const data = await body(req);
        const text = String(data.message || "").trim();
        if (parts[3] === "runs" && !text)
          return json(res, { error: "请输入消息" }, 400);
        if (text.length > 100000)
          return json(res, { error: "单条消息超过 100000 字符" }, 400);
        const session = await loadSession(id);
        const config = getSettings(true);
        if (active.has(id))
          return json(res, { error: "此会话已有任务在运行" }, 409);
        if (!config.model || !config.apiKey)
          return json(res, { error: "请先配置模型和 API Key" }, 400);
        const run = new AgentRun(session, config);
        runs.set(run.id, run);
        active.set(id, run);
        json(res, { runId: run.id, sessionId: id }, 202);
        setImmediate(() => {
          run.completion = run
            .execute(text, { compactOnly: parts[3] === "compact" })
            .catch((error) => {
              run.done = true;
              run.emit({ type: "error", message: error.message });
              run.emit({ type: "run_done", reason: "error" });
            })
            .finally(() => {
              active.delete(id);
              if (runs.size > 40)
                for (const [key, old] of runs) {
                  if (old.done && key !== run.id) runs.delete(key);
                  if (runs.size <= 30) break;
                }
            });
        });
        return;
      }
      if (parts[3] === "fork" && req.method === "POST") {
        const old = await loadSession(id);
        const data = await body(req);
        const fork = await createSession(`${old.title} · 分支`);
        const index = data.messageId
          ? old.messages.findIndex((m) => m.id === data.messageId) + 1
          : old.messages.length;
        fork.messages = structuredClone(old.messages.slice(0, index));
        while (fork.messages.at(-1)?.content.some((b) => b.type === "tool_use"))
          fork.messages.pop();
        fork.skills = [...old.skills];
        await saveSession(fork);
        return json(res, fork);
      }
    }
    if (parts[1] === "runs" && parts[2]) {
      const run = runs.get(parts[2]);
      if (!run)
        return json(res, { error: "任务已归档，请重新载入会话记录" }, 404);
      if (parts[3] === "stop" && req.method === "POST") {
        run.stop();
        return json(res, { ok: true });
      }
      if (parts[3] === "permissions" && req.method === "POST") {
        const data = await body(req);
        run.permission.decide(data.id, data.decision);
        return json(res, { ok: true });
      }
      if (parts[3] === "answers" && req.method === "POST") {
        const data = await body(req);
        run.answer(data.id, data.answers);
        return json(res, { ok: true });
      }
      if (parts[3] === "events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write(": connected\n\n");
        const unsubscribe = run.subscribe(
          (e) => {
            res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
          },
          Number(
            url.searchParams.get("after") || req.headers["last-event-id"] || 0,
          ),
        );
        const timer = setInterval(() => {
          if (run.done) res.end();
          else res.write(": ping\n\n");
        }, 3000);
        req.on("close", () => {
          unsubscribe();
          clearInterval(timer);
        });
        if (run.done) {
          unsubscribe();
          clearInterval(timer);
          res.end();
        }
        return;
      }
    }
    if (url.pathname === "/api/tools" && req.method === "GET") {
      const config = getSettings();
      const controller = new AbortController();
      const registry = new ToolRegistry(config, {
        emit: () => {},
        signal: controller.signal,
        permission: new PermissionManager(
          () => {},
          controller.signal,
          "readOnly",
        ),
        session: { skills: [] },
      });
      try {
        await registry.init();
        return json(res, {
          permissionMode: config.permissionMode,
          toolPermissions: config.toolPermissions,
          tools: registry.list().map((t) => ({
            name: t.name,
            description: t.description,
            schema: t.schema,
            safe: t.safe,
            dangerous: t.dangerous,
            permission: toolPermission(
              t,
              config.permissionMode,
              config.toolPermissions,
            ),
          })),
          mcp: registry.mcpStatus,
          skills: registry.skills.map((s) => ({
            name: s.name,
            description: s.description,
          })),
        });
      } finally {
        await registry.close();
      }
    }
    if (url.pathname === "/api/memory") {
      const config = getSettings();
      const files = ["CLAUDE.md", "AGENTS.md", ".claude/memory/MEMORY.md"];
      if (req.method === "GET")
        return json(
          res,
          await Promise.all(
            files.map(async (name) => {
              try {
                return {
                  name,
                  content: await fs.readFile(
                    await safePath(config.workspace, name),
                    "utf8",
                  ),
                  exists: true,
                };
              } catch (e) {
                if (e.code === "ENOENT")
                  return { name, content: "", exists: false };
                throw e;
              }
            }),
          ),
        );
      if (req.method === "PUT") {
        const data = await body(req);
        if (!files.includes(data.name) || typeof data.content !== "string")
          throw new Error("文件或内容无效");
        const file = await safePath(config.workspace, data.name, {
          write: true,
        });
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, data.content, "utf8");
        return json(res, { ok: true });
      }
    }
    return json(res, { error: "接口不存在" }, 404);
  } catch (error) {
    if (!res.headersSent)
      json(
        res,
        {
          error:
            error.code === "ENOENT"
              ? "记录或文件不存在"
              : error.message || String(error),
        },
        error.code === "ENOENT" ? 404 : 400,
      );
    else res.end();
  }
}
export async function start(
  port = Number(process.env.PORT || 18882),
  host = process.env.HOST || "127.0.0.1",
) {
  await initStore();
  await initAuth();
  const server = http.createServer(handler);
  server.requestTimeout = 0;
  server.headersTimeout = 30000;
  await new Promise((resolve) => server.listen(port, host, resolve));
  for (const event of ["SIGTERM", "SIGINT"])
    process.once(event, async () => {
      server.close();
      for (const run of active.values()) if (!run.done) run.stop();
      await Promise.race([
        Promise.allSettled([...active.values()].map((run) => run.completion)),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      await closeAllNativeSessions();
      server.closeAllConnections();
      process.exit(0);
    });
  console.log(
    `Agent Workbench listening on http://${host}:${server.address().port}`,
  );
  return server;
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
)
  start().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
