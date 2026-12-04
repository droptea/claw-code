// Keep one original native process alive across user turns. This preserves
// in-memory state (including PTC variables) as well as the durable transcript.
import { spawn } from "node:child_process";
import readline from "node:readline";
import { createHash } from "node:crypto";
import { modelGateway } from "./native-host.mjs";
const sessions = new Map();
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};

export async function nativeSession(run, create) {
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(run.config, (_k, v) =>
        typeof v === "function" ? undefined : v,
      ),
    )
    .digest("hex");
  let state = sessions.get(run.session.id);
  if (state?.closed) {
    await state.dispose();
    state = null;
  }
  if (state && state.fingerprint !== fingerprint) {
    await state.dispose();
    state = null;
  }
  if (!state) {
    state = new NativeSession(run, fingerprint);
    sessions.set(run.session.id, state);
    state.initializing = (async () => {
      try {
        state.gateway = await modelGateway(
          new Proxy(
            {},
            {
              get: (_target, key) => {
                const value = state.current[key];
                return typeof value === "function"
                  ? value.bind(state.current)
                  : value;
              },
            },
          ),
        );
        await create(state);
        await state.ready.promise;
      } catch (error) {
        await state.dispose();
        throw error;
      }
    })();
  }
  state.current = run;
  clearTimeout(state.idleTimer);
  const abort = () => {
    state.send({ type: "stop" });
    state.kill();
  };
  run.controller.signal.addEventListener("abort", abort, { once: true });
  try {
    if (run.controller.signal.aborted) abort();
    await state.initializing;
    return state;
  } finally {
    run.controller.signal.removeEventListener("abort", abort);
  }
}
class NativeSession {
  constructor(run, fingerprint) {
    this.current = run;
    this.id = run.session.id;
    this.fingerprint = fingerprint;
    this.ready = deferred();
    this.ready.promise.catch(() => {});
    this.closed = false;
    this.stderr = "";
  }
  spawn(command, args, options) {
    if (this.current.controller.signal.aborted)
      throw this.current.controller.signal.reason;
    this.child = spawn(command, args, {
      ...options,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdin.on("error", () => {});
    this.child.stderr.on("data", (b) => {
      this.stderr = (this.stderr + b).slice(-10000);
    });
    const fail = (error) => {
      this.ready.reject(error);
      this.active?.reject(error);
    };
    this.child.on("error", fail);
    this.exited = new Promise((resolve) =>
      this.child.once("exit", (code) => {
        const error = new Error(
          "Native runtime exited " + code + ": " + this.stderr,
        );
        fail(error);
        this.gateway?.close();
        this.closed = true;
        resolve();
        if (!this.disposing) void this.dispose();
      }),
    );
    readline
      .createInterface({ input: this.child.stdout })
      .on("line", (line) => {
        let packet;
        try {
          packet = JSON.parse(line);
        } catch {
          if (
            this.captureOutput &&
            this.active &&
            this.rawOutput.join("\n").length < 64000
          )
            this.rawOutput.push(line);
          return;
        }
        if (
          !packet ||
          typeof packet !== "object" ||
          typeof packet.type !== "string"
        ) {
          if (
            this.captureOutput &&
            this.active &&
            this.rawOutput.join("\n").length < 64000
          )
            this.rawOutput.push(line);
          return;
        }
        try {
          this.onPacket?.(this.current, packet);
          if (packet.type === "ready") this.ready.resolve();
          if (packet.type === "completed") this.active?.resolve();
          if (["native_error", "error"].includes(packet.type))
            fail(new Error(packet.message || packet.error));
        } catch (error) {
          fail(error);
        }
      });
  }
  send(packet) {
    if (this.child && !this.child.stdin.destroyed)
      this.child.stdin.write(JSON.stringify(packet) + "\n");
  }
  async command(run, packet) {
    if (this.active) throw new Error("Native session already running");
    if (this.closed) throw new Error("Native session closed");
    this.current = run;
    run.send = (p) => this.send(p);
    this.active = deferred();
    this.captureOutput = packet.type === "user" && packet.text?.startsWith("/");
    this.rawOutput = [];
    let timer;
    const abort = () => {
      this.send({ type: "stop" });
      timer = setTimeout(() => this.kill(), 2000);
      timer.unref();
    };
    run.controller.signal.addEventListener("abort", abort, { once: true });
    try {
      if (run.controller.signal.aborted) {
        abort();
        throw run.controller.signal.reason;
      }
      this.send(packet);
      await this.active.promise;
    } finally {
      clearTimeout(timer);
      run.controller.signal.removeEventListener("abort", abort);
      run.send = null;
      this.active = null;
      if (!this.closed) {
        this.lastUsed = Date.now();
        this.idleTimer = setTimeout(() => void this.dispose(), 300000);
        this.idleTimer.unref();
        const idle = [...sessions.values()]
          .filter((s) => !s.active && !s.closed)
          .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
        for (const old of idle.slice(2)) void old.dispose();
      }
    }
  }
  kill() {
    try {
      process.kill(-this.child.pid, "SIGTERM");
    } catch {}
  }
  async dispose() {
    if (this.disposing) return this.disposing;
    this.disposing = (async () => {
      clearTimeout(this.idleTimer);
      this.closed = true;
      this.send({ type: "shutdown" });
      this.child?.stdin.end();
      if (this.child) {
        const timer = setTimeout(() => this.kill(), 2000);
        timer.unref();
        await Promise.race([
          this.exited,
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]);
        clearTimeout(timer);
      }
      this.gateway?.close();
      await this.cleanup?.();
      if (sessions.get(this.id) === this) sessions.delete(this.id);
    })();
    return this.disposing;
  }
}
export async function closeNativeSession(id) {
  await sessions.get(id)?.dispose();
}
export async function closeAllNativeSessions() {
  await Promise.allSettled([...sessions.values()].map((s) => s.dispose()));
}
