import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const root =
  process.env.TEST_NATIVE_ROOT || path.resolve(import.meta.dirname, "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "native-environment-"));
process.env.AGENT_DATA_DIR = path.join(temp, "data");
process.env.AGENT_WORKSPACE = path.join(temp, "work");
const requests = [],
  dispatches = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const b of req) raw += b;
  const body = JSON.parse(raw);
  requests.push(body);
  let content = "environment-finished",
    toolCalls;
  const tool = body.tools?.find((t) => t.function.name.endsWith("probe_state"));
  if (tool && !body.messages.some((m) => m.role === "tool"))
    toolCalls = [
      {
        index: 0,
        id: "environment-call",
        type: "function",
        function: {
          name: tool.function.name,
          arguments: JSON.stringify({ label: "live-probe", limit: 2 }),
        },
      },
    ];
  if (body.tools?.length && !tool) {
    res.writeHead(400);
    res.end(
      JSON.stringify({
        error: {
          message:
            "Environment tool not exposed: " +
            body.tools.map((t) => t.function.name),
        },
      }),
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        id: "env-response",
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: toolCalls ? null : content,
              ...(toolCalls ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: null,
          },
        ],
      }) +
      "\n\ndata: " +
      JSON.stringify({
        id: "env-response",
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: toolCalls ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }) +
      "\n\ndata: [DONE]\n\n",
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
try {
  const store = await import(root + "/agent/store.mjs");
  await store.initStore();
  const { AgentRun } = await import(root + "/agent/engine.mjs");
  const session = await store.createSession();
  const run = new AgentRun(
    session,
    {
      ...store.defaults,
      model: "test-model",
      apiKey: "test-only",
      baseURL: `http://127.0.0.1:${server.address().port}/v1`,
      workspace: store.defaultWorkspace,
      permissionMode: "auto",
      systemPrompt: "Use only the supplied environment tools for this task.",
      externalTools: [
        {
          name: "probe_state",
          description: "Read current environment state",
          schema: {
            type: "object",
            properties: {
              label: { type: "string" },
              limit: { type: "integer" },
            },
            required: ["label", "limit"],
            additionalProperties: false,
          },
          readOnly: true,
        },
      ],
      externalDispatch: async (call) => {
        dispatches.push(call);
        return { verified: true, rows: [call.input.label] };
      },
    },
    { save: async () => {} },
  );
  run.subscribe((e) => {
    if (e.type === "error") console.error(e.message);
  });
  assert.equal(
    await run.execute("Call probe_state then report the result"),
    "completed",
  );
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].name, "probe_state");
  assert.deepEqual(dispatches[0].input, { label: "live-probe", limit: 2 });
  assert.ok(
    requests.some((r) =>
      r.messages.some(
        (m) =>
          m.role === "tool" && JSON.stringify(m.content).includes("verified"),
      ),
    ),
  );
  console.log(
    JSON.stringify({
      passed: true,
      transport: root.includes("vibekits")
        ? "native ToolRuntime"
        : "native MCP",
      dispatches: dispatches.length,
      modelRequests: requests.length,
    }),
  );
} finally {
  await (
    await import(root + "/agent/native-session.mjs")
  ).closeAllNativeSessions();
  server.closeAllConnections();
  server.close();
  await fs.rm(temp, { recursive: true, force: true });
}
