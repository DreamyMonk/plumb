import { SECRET_HEADER, type EngineSettings, type FromEngine, type ToEngine } from "@shared/engine-protocol";
import { utilityProcess, type UtilityProcess } from "electron";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { log } from "./log";
import { resource, workspaceDir } from "./paths";

const MAX_RESTARTS = 3;
const HEALTHY_AFTER_MS = 60_000;
const SHUTDOWN_MS = 8_000;

const newPipe = () => {
  const name = `plumb-${randomBytes(12).toString("hex")}`;
  return process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
};

interface Running {
  child: UtilityProcess;
  pipe: string;
  secret: string;
  ready: Promise<void>;
}

interface EngineEvents {
  message: [FromEngine];
  /** The engine stopped for good and could not be restarted. */
  dead: [string];
}

/** Starts, watches and talks to the engine process. */
export class Engine extends EventEmitter<EngineEvents> {
  private running: Running | null = null;
  private stopping = false;
  private restarts = 0;

  constructor(private readonly settings: () => EngineSettings) {
    super();
  }

  start(): Promise<void> {
    if (this.running) return this.running.ready;
    this.stopping = false;
    fs.mkdirSync(workspaceDir(), { recursive: true });
    const child = utilityProcess.fork(path.join(__dirname, "engine.js"), [], {
      serviceName: "Plumb engine",
      stdio: "pipe",
      env: { ...process.env, PLUMB_DATA_DIR: workspaceDir(), PLUMB_SAMPLES_DIR: resource("samples") },
    });
    const pipe = newPipe();
    const secret = randomBytes(32).toString("base64url");
    child.stdout?.on("data", (data) => log("engine", data));
    child.stderr?.on("data", (data) => log("engine", data));

    const startedAt = Date.now();
    const ready = new Promise<void>((resolve, reject) => {
      child.on("message", (message: FromEngine) => {
        if (message.type === "ready") resolve();
        if (message.type === "failed") {
          log("engine", `Could not start: ${message.message}`);
          reject(new Error(message.message));
        }
        this.emit("message", message);
      });
      child.once("exit", (code) => {
        reject(new Error("The engine stopped while starting."));
        if (this.running?.child === child) this.running = null;
        if (pipe.endsWith(".sock")) fs.rmSync(pipe, { force: true });
        if (this.stopping) return;
        log("app", `The engine stopped unexpectedly (code ${code}).`);
        if (Date.now() - startedAt > HEALTHY_AFTER_MS) this.restarts = 0;
        if (++this.restarts <= MAX_RESTARTS) void this.start().catch(() => {});
        else this.emit("dead", `It stopped ${MAX_RESTARTS + 1} times in a row.`);
      });
    });
    ready.catch(() => {}); // Each caller handles its own failure.
    this.running = { child, pipe, secret, ready };
    this.post({ type: "start", pipe, secret, settings: this.settings() });
    return ready;
  }

  private post(message: ToEngine): void {
    this.running?.child.postMessage(message);
  }

  applySettings(): void {
    this.post({ type: "settings", settings: this.settings() });
  }

  /** Lets the engine save and close the database before it exits. */
  async stop(): Promise<void> {
    this.stopping = true;
    const current = this.running;
    if (!current) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        log("app", "The engine took too long to close, so it was stopped.");
        current.child.kill();
      }, SHUTDOWN_MS);
      current.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      this.post({ type: "shutdown" });
    });
    this.running = null;
  }

  /** Opens a request to the engine over its private pipe. */
  async request(options: { path: string; method: string; headers?: Record<string, string>; signal?: AbortSignal }): Promise<http.ClientRequest> {
    const { ready, pipe, secret } = this.running ?? { ready: Promise.reject(new Error("The engine isn't running. Restart Plumb.")), pipe: "", secret: "" };
    await ready;
    return http.request({ socketPath: pipe, path: options.path, method: options.method, signal: options.signal, headers: { ...options.headers, [SECRET_HEADER]: secret }, agent: false });
  }

  /** Calls one of the engine's internal routes, which screens can't reach. */
  async call<T>(route: string, body: unknown): Promise<T> {
    const request = await this.request({ path: `/internal/${route}`, method: "POST", headers: { "Content-Type": "application/json" } });
    return new Promise<T>((resolve, reject) => {
      request.on("error", reject);
      request.on("response", (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (response.statusCode === 200) resolve(data as T);
            else reject(new Error(data.error ?? "The engine could not do that."));
          } catch (error) {
            reject(error);
          }
        });
      });
      request.end(JSON.stringify(body));
    });
  }
}
