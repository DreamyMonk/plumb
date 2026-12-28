import type { AiProvider } from "./ai-providers";
import type { LiveUpdate } from "./types";

// Messages between the main process and the engine process.

/** Sent to the engine only. Never forwarded to a window. */
export interface EngineSettings {
  ai: { provider: AiProvider; model: string; address: string; key: string | null };
  kafkaUsername: string | null;
  kafkaPassword: string | null;
  ingestPort: number;
  ingestLan: boolean;
}

export type ToEngine =
  | { type: "start"; pipe: string; secret: string; settings: EngineSettings }
  | { type: "settings"; settings: EngineSettings }
  | { type: "shutdown" };

export type FromEngine =
  | { type: "ready" }
  | { type: "failed"; message: string }
  | { type: "update"; update: LiveUpdate }
  | { type: "import-progress"; progress: ImportProgress }
  | { type: "closed" };

export interface ImportProgress {
  file: string;
  /** Position in the list being imported, from 1. */
  index: number;
  count: number;
  readBytes: number;
  totalBytes: number;
  stage: "reading" | "cleaning";
}

/** Header that proves a request came from this app's main process. */
export const SECRET_HEADER = "x-plumb-secret";
