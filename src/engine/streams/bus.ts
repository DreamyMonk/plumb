import { EventEmitter } from "node:events";
import type { ImportProgress } from "@shared/engine-protocol";
import type { LiveUpdate } from "@shared/types";

const bus = new EventEmitter().setMaxListeners(0);

export const publishUpdate = (update: LiveUpdate) => bus.emit("update", update);

export function subscribeUpdates(listener: (update: LiveUpdate) => void): () => void {
  bus.on("update", listener);
  return () => bus.off("update", listener);
}

export const reportProgress = (progress: ImportProgress) => bus.emit("import-progress", progress);

export function subscribeProgress(listener: (progress: ImportProgress) => void): () => void {
  bus.on("import-progress", listener);
  return () => bus.off("import-progress", listener);
}
