import { promises as fs } from "node:fs";
import path from "node:path";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";

export const projectRoot = path.resolve(import.meta.dirname, "..");
export const dataRoot = path.resolve(
  process.env.AGENT_DATA_DIR || path.join(projectRoot, ".agent-data"),
);
export const defaultWorkspace = path.resolve(
  process.env.AGENT_WORKSPACE || path.join(projectRoot, "workspace"),
);
export const defaults = {
  provider: "openai",
  baseURL: "https://api.openai.com/v1",
  model: "",
  systemPrompt: "",
  maxTokens: 4096,
  contextTokens: 64000,
  maxTurns: 0,
  maxConcurrency: 4,
  temperature: null,
  jsonSchema: null,
  permissionMode: "ask",
  toolPermissions: {},
  workspace: defaultWorkspace,
  autoCompact: true,
  streamingTools: true,
  extraBody: {},
  mcpServers: {},
  hooks: { Stop: [] },
};
let settings;
const keys = new Map();
let keyEncryption;
let settingsQueue = Promise.resolve();

export async function initStore() {
  await fs.mkdir(path.join(dataRoot, "sessions"), {
    recursive: true,
    mode: 0o700,
  });
  await fs.mkdir(defaultWorkspace, { recursive: true });
  try {
    settings = {
      ...defaults,
      ...JSON.parse(
        await fs.readFile(path.join(dataRoot, "settings.json"), "utf8"),
      ),
    };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    settings = { ...defaults };
  }
  const masterFile = path.join(dataRoot, "key-encryption.bin");
  try {
    keyEncryption = await fs.readFile(masterFile);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    keyEncryption = randomBytes(32);
    await fs.writeFile(masterFile, keyEncryption, { mode: 0o600 });
  }
  try {
    const stored = JSON.parse(
      await fs.readFile(path.join(dataRoot, "credentials.json"), "utf8"),
    );
    for (const [id, encrypted] of Object.entries(stored)) {
      const decoder = createDecipheriv(
        "aes-256-gcm",
        keyEncryption,
        Buffer.from(encrypted.iv, "hex"),
      );
      decoder.setAuthTag(Buffer.from(encrypted.tag, "hex"));
      keys.set(
        id,
        Buffer.concat([
          decoder.update(Buffer.from(encrypted.data, "hex")),
          decoder.final(),
        ]).toString("utf8"),
      );
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  // Repair interrupted tool pairs on restart, without replaying any tool action.
  for (const filename of await fs.readdir(path.join(dataRoot, "sessions"))) {
    if (!filename.endsWith(".json")) continue;
    const session = JSON.parse(
      await fs.readFile(path.join(dataRoot, "sessions", filename), "utf8"),
    );
    const pending = new Map();
    for (const m of session.messages)
      for (const b of m.content) {
        if (b.type === "tool_use") pending.set(b.id, b);
        if (b.type === "tool_result") pending.delete(b.tool_use_id);
      }
    const interrupted = session.runs.filter((r) => !r.endedAt);
    if (!pending.size && !interrupted.length) continue;
    const timestamp = new Date().toISOString();
    if (pending.size)
      session.messages.push({
        id: randomUUID(),
        role: "user",
        meta: true,
        timestamp,
        content: [...pending.keys()].map((id) => ({
          type: "tool_result",
          tool_use_id: id,
          is_error: true,
          content:
            "服务在工具结果写入前中断。没有自动重放操作；其执行结果未能从存档确认。",
        })),
      });
    for (const run of interrupted)
      Object.assign(run, { reason: "interrupted", endedAt: timestamp });
    await saveSession(session);
  }
}
async function persistKeys() {
  const stored = {};
  for (const [id, value] of keys) {
    const iv = randomBytes(12),
      encoder = createCipheriv("aes-256-gcm", keyEncryption, iv);
    const data = Buffer.concat([
      encoder.update(value, "utf8"),
      encoder.final(),
    ]);
    stored[id] = {
      iv: iv.toString("hex"),
      data: data.toString("hex"),
      tag: encoder.getAuthTag().toString("hex"),
    };
  }
  await atomicWrite(path.join(dataRoot, "credentials.json"), stored);
}
export async function atomicWrite(filename, data) {
  const tmp = `${filename}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await fs.rename(tmp, filename);
}
export function getSettings(secret = false) {
  const key = `${settings.provider}:${settings.baseURL}`;
  return {
    ...structuredClone(settings),
    hasKey: keys.has(key),
    ...(secret ? { apiKey: keys.get(key) || "" } : {}),
  };
}
function queueSettings(work) {
  const result = settingsQueue.then(work);
  settingsQueue = result.catch(() => {});
  return result;
}
export function updateSettings(patch) {
  return queueSettings(() => writeSettings(patch));
}
export function updatePermissions(patch) {
  return queueSettings(() => {
    if (
      !patch ||
      typeof patch !== "object" ||
      Array.isArray(patch) ||
      Object.keys(patch).some((key) => !["mode", "tool"].includes(key)) ||
      !Object.keys(patch).length
    )
      throw new Error("权限设置无效");
    const next = {};
    if ("mode" in patch) next.permissionMode = patch.mode;
    if ("tool" in patch) {
      const { name, decision } = patch.tool || {};
      if (
        typeof name !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(name) ||
        !["default", "allow", "ask", "deny"].includes(decision)
      )
        throw new Error("工具权限无效");
      next.toolPermissions = { ...settings.toolPermissions };
      if (decision === "default") delete next.toolPermissions[name];
      else next.toolPermissions[name] = decision;
    }
    return writeSettings(next);
  });
}
async function writeSettings(patch) {
  const next = { ...settings };
  for (const key of Object.keys(defaults))
    if (key in patch) next[key] = patch[key];
  if (!["openai", "anthropic"].includes(next.provider))
    throw new Error("不支持的接口类型");
  const u = new URL(next.baseURL);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw new Error("Base URL 必须是没有凭据、查询参数和片段的 HTTP(S) 地址");
  next.baseURL = next.baseURL.replace(/\/+$/, "");
  for (const [name, min, max] of [
    ["maxTokens", 128, 131072],
    ["contextTokens", 4096, 2000000],
    ["maxTurns", 0, 200],
    ["maxConcurrency", 1, 16],
  ]) {
    if (!Number.isInteger(next[name]) || next[name] < min || next[name] > max)
      throw new Error(`${name} 必须在 ${min}–${max} 之间`);
  }
  if (next.maxTokens >= next.contextTokens * 0.8)
    throw new Error("输出上限应小于上下文预算的 80%");
  if (
    next.temperature !== null &&
    (typeof next.temperature !== "number" ||
      next.temperature < 0 ||
      next.temperature > 2)
  )
    throw new Error("temperature 范围为 0–2，或留空");
  if (!["ask", "auto", "readOnly"].includes(next.permissionMode))
    throw new Error("权限模式无效");
  if (
    !next.toolPermissions ||
    typeof next.toolPermissions !== "object" ||
    Array.isArray(next.toolPermissions) ||
    Object.entries(next.toolPermissions).some(
      ([name, decision]) =>
        !/^[a-zA-Z0-9_-]{1,128}$/.test(name) ||
        !["allow", "ask", "deny"].includes(decision),
    )
  )
    throw new Error("工具权限无效");
  if (
    typeof next.workspace !== "string" ||
    !path.isAbsolute(next.workspace) ||
    !(await fs.stat(next.workspace)).isDirectory()
  )
    throw new Error("工作目录必须是现有绝对路径");
  next.workspace = await fs.realpath(next.workspace);
  for (const key of ["extraBody", "mcpServers", "hooks"])
    if (!next[key] || typeof next[key] !== "object" || Array.isArray(next[key]))
      throw new Error(`${key} 必须是 JSON 对象`);
  for (const key of [
    "messages",
    "model",
    "system",
    "tools",
    "tool_choice",
    "stream",
    "apiKey",
  ])
    if (key in next.extraBody) throw new Error(`附加参数不能覆盖 ${key}`);
  if (typeof next.model !== "string" || typeof next.systemPrompt !== "string")
    throw new Error("模型名和系统提示必须是字符串");
  const keyId = `${next.provider}:${next.baseURL}`;
  if (typeof patch.apiKey === "string" && patch.apiKey.trim())
    keys.set(keyId, patch.apiKey.trim());
  if (patch.clearKey) keys.delete(keyId);
  await persistKeys();
  await atomicWrite(path.join(dataRoot, "settings.json"), next);
  settings = next;
  return getSettings();
}
function sessionFile(id) {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error("会话 ID 无效");
  return path.join(dataRoot, "sessions", `${id}.json`);
}
export async function createSession(title = "新对话") {
  const now = new Date().toISOString();
  const session = {
    id: randomUUID(),
    title: title.slice(0, 80),
    createdAt: now,
    updatedAt: now,
    messages: [],
    events: [],
    runs: [],
    skills: [],
    compacted: null,
    usage: { input: 0, output: 0 },
  };
  await saveSession(session);
  return session;
}
export async function loadSession(id) {
  return JSON.parse(await fs.readFile(sessionFile(id), "utf8"));
}
export async function saveSession(session) {
  session.updatedAt = new Date().toISOString();
  await atomicWrite(sessionFile(session.id), session);
  const transcript =
    session.messages
      .map((m) =>
        JSON.stringify({
          type: m.role,
          uuid: m.id,
          timestamp: m.timestamp,
          isMeta: !!m.meta,
          message: { role: m.role, content: m.content },
        }),
      )
      .join("\n") + "\n";
  const file = sessionFile(session.id).replace(/\.json$/, ".jsonl"),
    tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, transcript, { mode: 0o600 });
  await fs.rename(tmp, file);
}
export async function listSessions() {
  const files = await fs.readdir(path.join(dataRoot, "sessions"));
  const sessions = await Promise.all(
    files
      .filter((f) => f.endsWith(".json"))
      .map(async (f) => {
        try {
          const s = JSON.parse(
            await fs.readFile(path.join(dataRoot, "sessions", f), "utf8"),
          );
          return {
            id: s.id,
            title: s.title,
            updatedAt: s.updatedAt,
            messageCount: s.messages.length,
            usage: s.usage,
          };
        } catch {
          return null;
        }
      }),
  );
  return sessions
    .filter(Boolean)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export async function deleteSession(id) {
  await fs.unlink(sessionFile(id));
  await fs.rm(sessionFile(id).replace(/\.json$/, ".jsonl"), { force: true });
}
export async function renameSession(id, title) {
  const s = await loadSession(id);
  s.title = String(title).slice(0, 80) || "新对话";
  await saveSession(s);
  return s;
}
