// Metadata for the settings page only. Execution stays inside the Rust runtime.
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { nativeBinary } from "./engine.mjs";
export async function safePath(root, input, { write = false } = {}) {
  const base = await fs.realpath(root),
    target = path.resolve(base, input || ".");
  const inside = (p) => p === base || p.startsWith(base + path.sep);
  if (!inside(target)) throw new Error("路径超出工作目录");
  let probe = target;
  for (;;) {
    try {
      if (!inside(await fs.realpath(probe)))
        throw new Error("符号链接指向工作目录外部");
      break;
    } catch (e) {
      if (!write || e.code !== "ENOENT") throw e;
      const parent = path.dirname(probe);
      if (parent === probe) throw e;
      probe = parent;
    }
  }
  return target;
}
export const toolPermission = (tool, mode = "ask", rules = {}) =>
  rules[tool.name] === "deny" || (mode === "readOnly" && tool.dangerous)
    ? "deny"
    : rules[tool.name] ||
      (mode === "auto" ? "allow" : mode === "readOnly" ? "allow" : "ask");
export class PermissionManager {
  constructor() {}
}
export class ToolRegistry {
  constructor(config) {
    this.config = config;
    this.tools = [];
    this.skills = [];
    this.mcpStatus = [];
  }
  async init() {
    const { stdout } = await promisify(execFile)(
      nativeBinary,
      ["--output-format", "json", "/tools"],
      {
        cwd: this.config.workspace,
        maxBuffer: 4 * 1024 * 1024,
        timeout: 15000,
      },
    );
    this.tools = JSON.parse(stdout).tools.map((t) => ({
      name: t.name,
      description: t.description,
      schema: t.input_schema,
      safe: t.required_permission === "read-only",
      dangerous: t.required_permission !== "read-only",
    }));
    this.mcpStatus = Object.keys(this.config.mcpServers || {}).map((name) => ({
      name,
      status: "configured; native discovery occurs at run startup",
    }));
  }
  list() {
    return this.tools;
  }
  async close() {}
}
