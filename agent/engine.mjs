import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import net from "node:net";
import { NativeRun } from "./native-host.mjs";
import { message } from "./context.mjs";
import {
  nativeSession,
  closeNativeSession,
  closeAllNativeSessions,
} from "./native-session.mjs";
import { projectRoot, dataRoot } from "./store.mjs";
export const nativeBinary =
  process.env.CLAW_NATIVE_BINARY ||
  path.join(
    projectRoot,
    process.env.AGENT_CONTAINER ? "runtime/claw" : ".web-runtime/claw",
  );
export { closeNativeSession, closeAllNativeSessions };
export class AgentRun extends NativeRun {
  observeResponse(content, usage, stopReason, requestId) {
    // The native CLI may filter provider chunks or make auxiliary requests.
    // Its conversation/events, rather than raw HTTP frames, own the history.
    this.session.usage.input += usage.input || 0;
    this.session.usage.output += usage.output || 0;
    this.emit({ type: "native_model_response", content, usage, stopReason, requestId });
  }
  async openModelGateway() {
    this.native = await nativeSession(this, async (state) => {
      const config = this.config,
        directory = path.join(dataRoot, "native", this.session.id);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const mcpServers = structuredClone(config.mcpServers || {});
      if (config.externalTools?.length) {
        const socketRoot = await fs.mkdtemp(
          path.join(os.tmpdir(), "claw-env-"),
        );
        const socket = path.join(socketRoot, "mcp.sock"),
          definitions = path.join(directory, "environment-tools.json");
        await fs.writeFile(definitions, JSON.stringify(config.externalTools), {
          mode: 0o600,
        });
        const bridge = net.createServer((connection) =>
          readline
            .createInterface({ input: connection })
            .on("line", async (line) => {
              let call;
              try {
                call = JSON.parse(line);
                const content = await state.current.config.externalDispatch(
                  call,
                  state.current.controller.signal,
                );
                connection.write(
                  JSON.stringify({ id: call.id, content }) + "\n",
                );
              } catch (e) {
                connection.write(
                  JSON.stringify({ id: call?.id, error: e.message }) + "\n",
                );
              }
            }),
        );
        await new Promise((resolve, reject) => {
          bridge.once("error", reject);
          bridge.listen(socket, resolve);
        });
        state.cleanup = async () => {
          bridge.close();
          await fs.rm(socketRoot, { recursive: true, force: true });
        };
        mcpServers.environment = {
          command: process.execPath,
          args: [
            path.join(projectRoot, "agent/environment-mcp.mjs"),
            definitions,
            socket,
          ],
          required: true,
        };
      }
      const permissions = {
        defaultMode:
          config.permissionMode === "auto"
            ? "danger-full-access"
            : config.permissionMode === "readOnly"
              ? "read-only"
              : "workspace-write",
        allow: [],
        deny: [],
        ask: [],
      };
      for (const [name, decision] of Object.entries(
        config.toolPermissions || {},
      ))
        permissions[
          decision === "allow" ? "allow" : decision === "deny" ? "deny" : "ask"
        ].push(name);
      await fs.writeFile(
        path.join(directory, "settings.json"),
        JSON.stringify({ permissions, mcpServers, hooks: config.hooks || {} }),
        { mode: 0o600 },
      );
      const model =
        config.provider === "anthropic"
          ? config.model
          : "openai/" + config.model;
      state.seedHistory = this.session.nativeState
        ? []
        : this.session.messages.filter((m) => m.runId !== this.id);
      state.onPacket = (run, p) => {
        if (p.type === "ready") {
          run.session.nativeSessionId = p.native_session_id;
          run.session.nativeState = {
            engine: "claw",
            sessionId: p.native_session_id,
            path: path.join(directory, "conversation.jsonl"),
          };
        } else if (p.type === "permission")
          run.approval(p, (decision) =>
            state.send({ type: "permission", id: p.id, decision }),
          );
        else if (p.type === "tool_result") run.addResult(p.result);
        else if (p.type === "tool_call") {
          run.calls.set(p.call.id, p.call);
          run.session.messages.push(message("assistant", [p.call], { runId: run.id }));
          run.emit({ type: "tool_call", call: p.call });
          run.emit({ type: "tool_start", call: p.call });
        }
        else if (p.type === "compact_done" || p.type === "native_turn_start")
          run.emit(p);
        else if (p.type === "completed") {
          if (Array.isArray(p.session?.messages)) {
            run.session.messages = p.session.messages.filter(m => m.role !== "system").map((m, i) => {
              const content = m.blocks.map(b => {
                if (b.type === "tool_use") {
                  let input; try { input = JSON.parse(b.input); } catch { input = b.input; }
                  return { type: "tool_use", id: b.id, name: b.name, input };
                }
                if (b.type === "tool_result") return { type: "tool_result", tool_use_id: b.tool_use_id, content: b.output, is_error: b.is_error };
                return b;
              });
              const role = m.role === "tool" ? "user" : m.role;
              const prior = run.session.messages[i];
              return prior?.role === role && JSON.stringify(prior.content) === JSON.stringify(content)
                ? prior : message(role, content, { runId: run.id });
            });
            const last = [...run.session.messages].reverse().find(m => m.role === "assistant");
            if (last) run.emit({ type: "model_response", content: last.content, usage: { input: 0, output: 0 }, stopReason: "native_completed" });
          }
          run.session.nativeState = {
            ...run.session.nativeState,
            compaction: p.session?.compaction,
          };
          if (state.captureOutput && state.rawOutput.length) {
            const content = [
              {
                type: "text",
                text:
                  "```text\n" +
                  state.rawOutput.join("\n").replace(/\x1b\[[0-9;]*m/g, "") +
                  "\n```",
              },
            ];
            const id = "cli-" + run.id;
            run.session.messages.push(
              message("assistant", content, {
                runId: run.id,
                requestId: id,
                nativeCLI: true,
              }),
            );
            run.emit({
              type: "model_response",
              requestId: id,
              content,
              usage: { input: 0, output: 0 },
              stopReason: "native_command",
            });
          }
        }
      };
      state.spawn(
        nativeBinary,
        [
          "--cwd",
          config.workspace,
          "--allow-broad-cwd",
          "--model",
          model,
          "--permission-mode",
          permissions.defaultMode,
          "--output-format",
          "json",
          "prompt",
          "__browser_transport__",
        ],
        {
          cwd: config.workspace,
          env: {
            ...process.env,
            CLAW_WEB_PROTOCOL: "1",
            CLAW_WEB_PERMISSION_MODE:
              config.permissionMode === "ask" ? "prompt" : "",
            CLAW_WEB_SESSION_PATH: path.join(directory, "conversation.jsonl"),
            CLAW_CONFIG_HOME: directory,
            CLAW_WEB_MAX_TOKENS: String(config.maxTokens),
            CLAW_WEB_MAX_ITERATIONS: String(config.maxTurns || 0),
            CLAUDE_CODE_AUTO_COMPACT_INPUT_TOKENS: String(
              config.autoCompact === false
                ? 4294967295
                : Math.max(
                    1000,
                    config.contextTokens - config.maxTokens - 13000,
                  ),
            ),
            OPENAI_API_KEY: state.gateway.token,
            OPENAI_BASE_URL: state.gateway.baseURL,
            ANTHROPIC_API_KEY: state.gateway.token,
            ANTHROPIC_BASE_URL: state.gateway.baseURL,
            CLAW_DOMAIN_POLICY: config.systemPrompt || "",
            ...(config.externalTools?.length
              ? {
                  CLAW_WEB_ALLOWED_TOOLS: JSON.stringify(
                    config.externalTools.map(
                      (t) =>
                        "mcp__environment__" +
                        t.name.replace(/[^a-zA-Z0-9_]/g, "_"),
                    ),
                  ),
                }
              : {}),
          },
        },
      );
    });
    return { ...this.native.gateway, close() {} };
  }
  async runNative(text, { compactOnly }) {
    const history = this.native.seedHistory;
    this.native.seedHistory = [];
    await this.native.command(this, {
      type: compactOnly ? "compact" : "user",
      text,
      history,
    });
  }
  async dispose() {
    await closeNativeSession(this.session.id);
  }
}
