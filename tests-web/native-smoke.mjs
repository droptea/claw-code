import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
const root = await mkdtemp(path.join(os.tmpdir(), "vibe-web-test-"));
process.env.AGENT_DATA_DIR = path.join(root, "data");
process.env.AGENT_WORKSPACE = path.join(root, "work");
const requests = [];
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const b of req) body += b;
  const input = JSON.parse(body);
  requests.push(input);
  const content = input.messages.some((m) =>
    JSON.stringify(m).includes("first-message"),
  )
    ? "native-web-ok"
    : "Native title";
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        id: "test",
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content },
            finish_reason: null,
          },
        ],
      }) +
      "\n\ndata: " +
      JSON.stringify({
        id: "test",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }) +
      "\n\ndata: [DONE]\n\n",
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const store = await import("../agent/store.mjs");
  await store.initStore();
  const { AgentRun } = await import("../agent/engine.mjs");
  const session = await store.createSession("Native test");
  const config = {
    ...store.defaults,
    model: "test-model",
    apiKey: "fake-test-key",
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    workspace: path.join(root, "work"),
    permissionMode: "auto",
  };
  const run = new AgentRun(session, config, { save: async () => {} });
  run.subscribe((e) => {
    if (e.type === "error") console.error(e.message);
  });
  const result = await run.execute("first-message");
  assert.equal(result, "completed");
  assert.ok(requests.length > 0);
  assert.ok(
    session.messages.some(
      (m) =>
        m.role === "assistant" &&
        m.content.some((b) => b.text === "native-web-ok"),
    ),
  );
  const nativePid = run.native.child.pid;
  const second = new AgentRun(session, config, { save: async () => {} });
  assert.equal(await second.execute("second-message"), "completed");
  assert.equal(second.native.child.pid, nativePid);
  await second.dispose();
  const third = new AgentRun(session, config, { save: async () => {} });
  assert.equal(await third.execute("third-message"), "completed");
  assert.notEqual(third.native.child.pid, nativePid);
  await third.dispose();
  assert.ok(
    requests.some(
      (r) =>
        r.messages.some((m) => JSON.stringify(m).includes("first-message")) &&
        r.messages.some((m) => JSON.stringify(m).includes("second-message")),
    ),
  );
  console.log(
    JSON.stringify({
      passed: true,
      modelRequests: requests.length,
      resume: true,
      engine: "original-claw-rust-runtime",
    }),
  );
} finally {
  await (await import("../agent/native-session.mjs")).closeAllNativeSessions();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
