// Evaluation environment tools enter Claw through its original MCP client.
import fs from "node:fs/promises";
import net from "node:net";
import readline from "node:readline";
const tools = JSON.parse(await fs.readFile(process.argv[2], "utf8"));
const socket = net.createConnection(process.argv[3]);
const waiters = new Map();
readline.createInterface({ input: socket }).on("line", (line) => {
  const r = JSON.parse(line);
  const w = waiters.get(r.id);
  if (!w) return;
  waiters.delete(r.id);
  r.error ? w.reject(new Error(r.error)) : w.resolve(r.content);
});
// This Rust snapshot uses Content-Length stdio framing (its own fixture does
// too). Keep that transport contract rather than altering the original client.
const send = (value) => {
  const body = Buffer.from(JSON.stringify(value));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};
async function handle(line) {
  let r;
  try {
    r = JSON.parse(line);
    if (r.id === undefined) return;
    let result;
    if (r.method === "initialize")
      result = {
        protocolVersion: r.params.protocolVersion,
        serverInfo: { name: "evaluation-environment", version: "1.0" },
        capabilities: { tools: {} },
      };
    else if (r.method === "tools/list")
      result = {
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.schema,
          annotations: { readOnlyHint: t.readOnly === true },
        })),
      };
    else if (r.method === "tools/call") {
      const id = "env-" + r.id;
      const content = await new Promise((resolve, reject) => {
        waiters.set(id, { resolve, reject });
        socket.write(
          JSON.stringify({
            id,
            name: r.params.name,
            input: r.params.arguments || {},
          }) + "\n",
        );
      });
      result = {
        content: [
          {
            type: "text",
            text:
              typeof content === "string" ? content : JSON.stringify(content),
          },
        ],
      };
    } else if (r.method === "ping") result = {};
    else throw new Error("Method not supported");
    send({ jsonrpc: "2.0", id: r.id, result });
  } catch (e) {
    send({
      jsonrpc: "2.0",
      id: r?.id,
      error: { code: -32603, message: e.message },
    });
  }
}
let inputBuffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  for (;;) {
    const boundary = inputBuffer.indexOf("\r\n\r\n");
    if (boundary < 0) return;
    const match = /Content-Length:\s*(\d+)/i.exec(
      inputBuffer.subarray(0, boundary).toString(),
    );
    if (!match) throw new Error("Missing MCP Content-Length");
    const length = Number(match[1]);
    if (length > 16 * 1024 * 1024) throw new Error("MCP frame too large");
    if (inputBuffer.length < boundary + 4 + length) return;
    const frame = inputBuffer
      .subarray(boundary + 4, boundary + 4 + length)
      .toString();
    inputBuffer = inputBuffer.subarray(boundary + 4 + length);
    void handle(frame);
  }
});
