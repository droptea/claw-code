import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
process.env.TEST_NATIVE_ROOT ||= path.resolve(import.meta.dirname, "..");
const temp = await mkdtemp(path.join(os.tmpdir(), "native-tool-proof-"));
process.env.AGENT_DATA_DIR = path.join(temp, "data");
process.env.AGENT_WORKSPACE = path.join(temp, "work");
const requests = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push(body);
  const title = (body.messages?.[0]?.content || "").includes?.(
    "Create a concise title",
  );
  const main =
    !title && JSON.stringify(body.messages).includes("RUN-NATIVE-TOOL");
  const hasResult = body.messages.some((m) => m.role === "tool");
  let msg = {
      role: "assistant",
      content: main ? "native-tool-complete" : "Native title",
    },
    reason = "stop";
  if (main && !hasResult) {
    const tool = body.tools?.find(
      (t) => t.function.name === "bash" || t.function.name === "Bash",
    );
    if (!tool) {
      res.writeHead(400);
      res.end(
        JSON.stringify({
          error: {
            message:
              "No original Bash tool: " +
              JSON.stringify(body.tools?.map((t) => t.function.name)),
          },
        }),
      );
      return;
    }
    msg = {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          index: 0,
          id: "native-bash-call",
          type: "function",
          function: {
            name: tool.function.name,
            arguments: JSON.stringify({
              command: "printf native-tool-ok > native-proof.txt",
              description: "Write isolated test proof",
              ...(process.env.TEST_NATIVE_MODE === "ask" &&
              process.env.TEST_NATIVE_ROOT.includes("vibekits")
                ? {
                    sandbox_permissions: "workspace-write",
                    justification:
                      "Write the isolated proof file requested by this test",
                  }
                : {}),
            }),
          },
        },
      ],
    };
    reason = "tool_calls";
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        id: "native-tool-response",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: msg, finish_reason: null }],
      }) +
      "\n\ndata: " +
      JSON.stringify({
        id: "native-tool-response",
        choices: [{ index: 0, delta: {}, finish_reason: reason }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }) +
      "\n\ndata: [DONE]\n\n",
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const store = await import(process.env.TEST_NATIVE_ROOT + "/agent/store.mjs");
  await store.initStore();
  const { AgentRun } = await import(
    process.env.TEST_NATIVE_ROOT + "/agent/engine.mjs"
  );
  const session = await store.createSession("Native tools");
  const run = new AgentRun(
    session,
    {
      ...store.defaults,
      model: "test-model",
      apiKey: "fake-only",
      baseURL: `http://127.0.0.1:${server.address().port}/v1`,
      workspace: store.defaultWorkspace,
      permissionMode: process.env.TEST_NATIVE_MODE || "auto",
    },
    { save: async () => {} },
  );
  run.subscribe((e) => {
    if (e.type === "permission") run.permission.decide(e.id, "once");
    if (e.type === "error") console.error(e.message);
  });
  assert.equal(
    await run.execute(
      "RUN-NATIVE-TOOL: write native-proof.txt then report success",
    ),
    "completed",
  );
  assert.equal(
    await readFile(
      path.join(store.defaultWorkspace, "native-proof.txt"),
      "utf8",
    ),
    "native-tool-ok",
  );
  assert.ok(
    requests.some((r) =>
      r.messages.some(
        (m) => m.role === "tool" && m.tool_call_id === "native-bash-call",
      ),
    ),
  );
  assert.ok(
    session.messages.some((m) =>
      m.content.some(
        (b) =>
          b.type === "tool_result" &&
          b.tool_use_id === "native-bash-call" &&
          !b.is_error,
      ),
    ),
  );
  console.log(
    JSON.stringify({
      passed: true,
      requests: requests.length,
      mode: process.env.TEST_NATIVE_MODE || "auto",
      approvals: run.events.filter((e) => e.type === "permission").length,
      execution: "actual native Bash, not a stub",
    }),
  );
} finally {
  await (await import("../agent/native-session.mjs")).closeAllNativeSessions();
  server.closeAllConnections();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
