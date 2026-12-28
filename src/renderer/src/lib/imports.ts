import type { ImportProgress } from "@shared/engine-protocol";
import { useSyncExternalStore } from "react";
import { notifyDatasets } from "./client";

// A big import takes minutes, and people move to other screens meanwhile. Its state lives
// here rather than on one screen, so progress and errors are still there on the way back.

interface ImportState {
  busy: boolean;
  progress: ImportProgress | null;
  errors: { file: string; message: string }[];
}

let state: ImportState = { busy: false, progress: null, errors: [] };
const listeners = new Set<() => void>();

function set(patch: Partial<ImportState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const useImports = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );

export async function importFiles(files: File[]): Promise<void> {
  if (state.busy || files.length === 0) return;
  set({ busy: true, errors: [] });
  const stop = window.plumb.onImportProgress((progress) => set({ progress }));
  try {
    const result = await window.plumb.importFiles(files);
    set({ errors: result.errors });
  } catch (error) {
    set({ errors: [{ file: "Import", message: error instanceof Error ? error.message : String(error) }] });
  } finally {
    stop();
    set({ busy: false, progress: null });
    notifyDatasets();
  }
}

export const dismissImportError = (error: ImportState["errors"][number]) => set({ errors: state.errors.filter((e) => e !== error) });
