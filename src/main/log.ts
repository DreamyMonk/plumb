import fs from "node:fs";
import path from "node:path";
import { logFile } from "./paths";

const MAX_BYTES = 2 * 1024 * 1024;

/** One small log for problem reports. It never holds data, queries or keys. */
export function log(source: "app" | "engine", message: unknown): void {
  const text = message instanceof Error ? (message.stack ?? message.message) : String(message);
  const line = `${new Date().toISOString()} [${source}] ${text.trimEnd()}\n`;
  try {
    const file = logFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, line);
  } catch {
    // Logging must never break the app.
  }
  if (process.env.ELECTRON_RENDERER_URL) process.stderr.write(line);
}
