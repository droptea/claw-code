// Browser and benchmark transport only. The native runtime owns every agent step.
import http from "node:http";
import { randomUUID, randomBytes } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { saveSession, dataRoot } from "./store.mjs";
import { message } from "./context.mjs";

export class NativeRun {
  constructor(session, config, options = {}) {
    this.session = session;
    this.config = config;
    this.id = randomUUID();
    this.controller = new AbortController();
    this.listeners = new Set();
    this.events = [];
    this.seq = 0;
    this.done = false;
    this.save = options.save || saveSession;
    this.calls = new Map();
    this.results = new Set();
    for (const m of session.messages)
      for (const b of m.content)
        if (b.type === "tool_result") this.results.add(b.tool_use_id);
    this.pendingApprovals = new Map();
    this.permission = {
      decide: (id, decision) => {
        const fn = this.pendingApprovals.get(id);
        if (!fn) throw new Error("审批已失效");
        this.pendingApprovals.delete(id);
        fn(decision);
      },
      configure: (mode, rules) => {
        this.config.permissionMode = mode;
        this.config.toolPermissions = rules;
      },
    };
  }
  emit(event) {
    if (
      ["text_delta", "thinking_delta", "tool_call", "model_response"].includes(
        event.type,
      ) &&
      !event.requestId
    )
      event = { ...event, requestId: this.currentRequestId };
    const e = {
      ...event,
      seq: ++this.seq,
      runId: this.id,
      at: new Date().toISOString(),
    };
    this.events.push(e);
    if (!["text_delta", "thinking_delta", "tool_output"].includes(e.type))
      this.session.events.push(e);
    for (const listener of this.listeners) {
      try {
        listener(e);
      } catch {}
    }
    return e;
  }
  subscribe(listener, after = 0) {
    for (const e of this.events) if (e.seq > after) listener(e);
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  stop() {
    this.controller.abort(new Error("用户停止了任务"));
    this.send?.({ type: "stop" });
  }
  approval(packet, answer) {
    const mode = this.config.permissionMode;
    const rule = this.config.toolPermissions?.[packet.tool];
    if (rule === "deny" || mode === "readOnly") return answer("deny");
    if (rule === "allow" || mode === "auto") return answer("once");
    const id = packet.id || randomUUID();
    this.pendingApprovals.set(id, (decision) => {
      this.emit({ type: "permission_result", id, decision });
      answer(decision);
    });
    this.emit({ ...packet, type: "permission", id });
  }
  addResult(result) {
    if (this.results.has(result.tool_use_id)) return;
    this.results.add(result.tool_use_id);
    this.session.messages.push(
      message("user", [result], { runId: this.id, meta: true }),
    );
    this.emit({ type: "tool_result", result });
  }
  observeRequest(request) {
    for (const m of request.messages || []) {
      if (m.role === "tool" && this.calls.has(m.tool_call_id))
        this.addResult({
          type: "tool_result",
          tool_use_id: m.tool_call_id,
          content: m.content,
          is_error:
            typeof m.content === "string" && /<tool_use_error>/.test(m.content),
        });
      if (m.role === "user" && Array.isArray(m.content))
        for (const b of m.content)
          if (b.type === "tool_result" && this.calls.has(b.tool_use_id))
            this.addResult(b);
    }
    this.requests++;
    this.currentRequestId = randomUUID();
    this.emit({
      type: "model_request",
      requestId: this.currentRequestId,
      requestNumber: this.requests,
      turn: this.requests,
      request,
      url: new URL(this.config.baseURL).origin,
    });
  }
  observeResponse(content, usage, stopReason, requestId = this.currentRequestId) {
    if (!content.length) return;
    this.session.messages.push(
      message("assistant", content, {
        runId: this.id,
        requestId,
        usage,
        stopReason,
      }),
    );
    for (const b of content)
      if (b.type === "tool_use") {
        this.calls.set(b.id, b);
        this.emit({ type: "tool_call", call: b });
      }
    this.session.usage.input += usage.input || 0;
    this.session.usage.output += usage.output || 0;
    this.emit({ type: "model_response", content, usage, stopReason, requestId });
  }
  async execute(text, { compactOnly = false } = {}) {
    let reason = "completed";
    this.requests = 0;
    const record = {
      id: this.id,
      startedAt: new Date().toISOString(),
      model: this.config.model,
      provider: this.config.provider,
    };
    this.session.runs.push(record);
    if (text)
      this.session.messages.push(message("user", text, { runId: this.id }));
    if (this.session.title === "新对话" && text)
      this.session.title = text.replace(/\s+/g, " ").slice(0, 36);
    this.emit({
      type: "run_start",
      sessionId: this.session.id,
      model: this.config.model,
      provider: this.config.provider,
      workspace: this.config.workspace,
    });
    await this.save(this.session);
    try {
      const gateway = this.openModelGateway
        ? await this.openModelGateway()
        : await modelGateway(this);
      this.gateway = gateway;
      await this.runNative(text, {
        compactOnly,
        baseURL: gateway.baseURL,
        apiKey: gateway.token,
        dataRoot,
      });
    } catch (error) {
      reason = this.controller.signal.aborted ? "cancelled" : "error";
      this.emit({
        type: "error",
        message: String(error.message || error).replaceAll(
          this.config.apiKey || "\0",
          "[REDACTED]",
        ),
      });
    } finally {
      if (this.controller.signal.aborted) reason = "cancelled";
      for (const [id, call] of this.calls)
        if (!this.results.has(id)) {
          if (reason === "completed") reason = "error";
          this.addResult({
            type: "tool_result",
            tool_use_id: id,
            content:
              "Native execution ended before its result was observed; consult the native session before retrying.",
            is_error: true,
          });
        }
      this.pendingApprovals.clear();
      this.gateway?.close();
      Object.assign(record, {
        reason,
        requests: this.requests,
        turns: this.requests,
        endedAt: new Date().toISOString(),
      });
      this.done = true;
      this.emit({
        type: "run_done",
        reason,
        turns: this.requests,
        requests: this.requests,
        usage: this.session.usage,
      });
      await this.save(this.session);
    }
    return reason;
  }
}

export async function modelGateway(run) {
  const token = randomBytes(24).toString("hex");
  const server = http.createServer(async (req, res) => {
    try {
      if (
        ![
          req.headers.authorization?.replace(/^Bearer /, ""),
          req.headers["x-api-key"],
        ].includes(token)
      ) {
        res.writeHead(401);
        res.end();
        return;
      }
      if (
        req.method === "GET" &&
        new URL(req.url, "http://localhost").pathname.endsWith("/models")
      ) {
        const response = await fetch(
          run.config.baseURL.replace(/\/+$/, "") + "/models",
          {
            headers:
              run.config.provider === "anthropic"
                ? {
                    "x-api-key": run.config.apiKey,
                    "anthropic-version": "2023-06-01",
                  }
                : { authorization: "Bearer " + run.config.apiKey },
            signal: run.controller.signal,
          },
        );
        res.writeHead(response.status, {
          "content-type":
            response.headers.get("content-type") || "application/json",
        });
        await pipeline(Readable.fromWeb(response.body), res);
        return;
      }
      let raw = "";
      for await (const b of req) {
        raw += b;
        if (raw.length > 16 * 1024 * 1024)
          throw new Error("Native model request exceeds transport limit");
      }
      const body = JSON.parse(raw);
      // Model configuration only; the native engine retains ownership of history,
      // tools, streaming and output budgets. Extensions can explicitly set thinking.
      const protectedFields = new Set([
        "model", "messages", "system", "tools", "tool_choice", "stream",
        "max_tokens", "max_completion_tokens",
      ]);
      for (const [key, value] of Object.entries(run.config.extraBody || {}))
        if (!protectedFields.has(key) && key !== "__proto__") body[key] = value;
      run.observeRequest(body);
      const requestId = run.currentRequestId;
      const suffix =
        run.config.provider === "anthropic" ? "/messages" : "/chat/completions";
      let url = run.config.baseURL.replace(/\/+$/, "");
      if (!url.endsWith(suffix))
        url += (new URL(url).pathname === "/" ? "/v1" : "") + suffix;
      const headers = {
        "content-type": "application/json",
        ...(run.config.provider === "anthropic"
          ? {
              "x-api-key": run.config.apiKey,
              "anthropic-version": "2023-06-01",
            }
          : { authorization: "Bearer " + run.config.apiKey }),
      };
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: run.controller.signal,
      });
      if (!response.ok) {
        let error = await response.text();
        error = error.replaceAll(run.config.apiKey || "\0", "[REDACTED]");
        res.writeHead(response.status, {
          "content-type":
            response.headers.get("content-type") || "application/json",
        });
        res.end(error);
        return;
      }
      res.writeHead(response.status, {
        "content-type":
          response.headers.get("content-type") || "application/json",
      });
      const observer = new ResponseObserver(
        run,
        response.headers.get("content-type")?.includes("text/event-stream"),
        requestId,
      );
      await pipeline(Readable.fromWeb(response.body), observer, res);
    } catch (error) {
      if (!res.headersSent)
        res.writeHead(502, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: String(error.message || error).replaceAll(
              run.config.apiKey || "\0",
              "[REDACTED]",
            ),
          },
        }),
      );
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    token,
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

// Observation must never change the bytes or lifetime of the model response.
class ResponseObserver extends Transform {
  constructor(run, sse, requestId = run.currentRequestId) {
    super();
    this.run = run;
    this.sse = sse;
    this.requestId = requestId;
    this.decoder = new TextDecoder();
    this.buffer = '';
    this.blocks = new Map();
    this.calls = new Map();
    this.text = '';
    this.usage = { input: 0, output: 0 };
    this.stopReason = null;
    this.finalized = false;
    this.disabled = false;
  }
  emitObservation(event) {
    try { this.run.emit({ ...event, requestId: this.requestId }); } catch {}
  }
  diagnostic(stage, error) {
    this.emitObservation({ type: 'model_observation_error', stage, message: String(error?.message || error) });
  }
  accept(e) {
    if (e.type === 'message' && Array.isArray(e.content)) {
      e.content.forEach((b, i) => this.blocks.set(i, { ...b, _json: '' }));
      this.usage = { input: e.usage?.input_tokens || 0, output: e.usage?.output_tokens || 0 };
      this.stopReason = e.stop_reason;
    }
    if (e.type === 'content_block_start') this.blocks.set(e.index, { ...e.content_block, _json: '' });
    if (e.type === 'content_block_delta') {
      const b = this.blocks.get(e.index);
      if (b) {
        if (e.delta.type === 'text_delta') {
          b.text = (b.text || '') + e.delta.text;
          this.emitObservation({ type: 'text_delta', text: e.delta.text });
        }
        if (e.delta.type === 'input_json_delta') b._json += e.delta.partial_json;
        if (e.delta.type === 'thinking_delta') {
          b.thinking = (b.thinking || '') + e.delta.thinking;
          this.emitObservation({ type: 'thinking_delta', text: e.delta.thinking });
        }
      }
    }
    if (e.type === 'message_start') this.usage.input = e.message?.usage?.input_tokens || 0;
    if (e.type === 'message_delta') {
      this.stopReason = e.delta?.stop_reason || this.stopReason;
      this.usage.output = e.usage?.output_tokens ?? this.usage.output;
    }
    if (e.usage) {
      this.usage.input = e.usage.prompt_tokens ?? this.usage.input;
      this.usage.output = e.usage.completion_tokens ?? this.usage.output;
    }
    const c = e.choices?.[0];
    if (c) {
      if (c.finish_reason) this.stopReason = c.finish_reason;
      const d = c.delta || c.message || {};
      if (d.content) {
        this.text += d.content;
        this.emitObservation({ type: 'text_delta', text: d.content });
      }
      if (d.reasoning_content) this.emitObservation({ type: 'thinking_delta', text: d.reasoning_content });
      for (const [position, t] of (d.tool_calls || []).entries()) {
        const index = t.index ?? position;
        let call = this.calls.get(index);
        if (!call) this.calls.set(index, call = { id: '', name: '', json: '' });
        if (t.id) call.id = t.id;
        if (t.function?.name) call.name += t.function.name;
        if (t.function?.arguments) call.json += t.function.arguments;
      }
    }
    if (e.type === 'message_stop') this.finishObservation('message_stop');
  }
  frame(frame) {
    const data = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') return this.finishObservation('done');
    try { this.accept(JSON.parse(data)); } catch (error) { this.diagnostic('frame', error); }
  }
  parseInput(json) {
    try { return { input: JSON.parse(json || '{}') }; }
    catch (error) {
      this.diagnostic('tool_arguments', error);
      return { input: {}, inputError: { rawArguments: json, message: String(error.message) } };
    }
  }
  finishObservation(terminal) {
    if (this.finalized) return;
    this.finalized = true;
    try {
      const content = this.blocks.size ? [...this.blocks.values()].map(b => {
        const { _json, ...block } = b;
        return block.type === 'tool_use' && _json ? { ...block, ...this.parseInput(_json) } : block;
      }) : [
        ...(this.text ? [{ type: 'text', text: this.text }] : []),
        ...[...this.calls.values()].map(c => ({ type: 'tool_use', id: c.id, name: c.name, ...this.parseInput(c.json) })),
      ];
      this.run.observeResponse(content, this.usage, this.stopReason, this.requestId);
      this.emitObservation({ type: 'model_transport_end', terminal, stopReason: this.stopReason });
    } catch (error) { this.diagnostic('response_callback', error); }
  }
  _transform(chunk, encoding, done) {
    this.push(chunk);
    try {
      if (!this.disabled && !this.finalized) {
        this.buffer += this.decoder.decode(chunk, { stream: true });
        if (this.sse) {
          let m;
          while ((m = /\r?\n\r?\n/.exec(this.buffer))) {
            const frame = this.buffer.slice(0, m.index);
            this.buffer = this.buffer.slice(m.index + m[0].length);
            this.frame(frame);
          }
        }
        if (this.buffer.length > 8 * 1024 * 1024) {
          this.disabled = true;
          this.buffer = '';
          this.diagnostic('buffer', new Error('Response observation buffer limit reached; forwarding continues'));
        }
      }
    } catch (error) { this.diagnostic('observer', error); }
    done();
  }
  _flush(done) {
    try {
      if (!this.disabled && !this.finalized) {
        this.buffer += this.decoder.decode();
        if (this.sse) { if (this.buffer.trim()) this.frame(this.buffer); }
        else this.accept(JSON.parse(this.buffer));
        this.finishObservation('http_eof');
      }
    } catch (error) { this.diagnostic('eof', error); }
    done();
  }
}
