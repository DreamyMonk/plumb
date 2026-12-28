import { dialog, type BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { Engine } from "./engine-process";
import { log } from "./log";
import { workspaceDir } from "./paths";

const DATABASE = "workspace.duckdb";

/** Accepts the old project folder or the .data folder inside it. */
export function findWorkspace(folder: string): string | null {
  return [folder, path.join(folder, ".data"), path.join(folder, "workspace")].find((dir) => fs.existsSync(path.join(dir, DATABASE))) ?? null;
}

/** Copies `source` in place of `current`, keeping the current one. On failure nothing changes. */
export async function replaceWorkspace(source: string, current: string): Promise<string | null> {
  const backup = `${current}-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const incoming = `${current}-incoming`;
  await fs.promises.rm(incoming, { recursive: true, force: true });
  try {
    await fs.promises.cp(source, incoming, { recursive: true, filter: (from) => path.relative(source, from).split(path.sep)[0] !== "imports" });
    const hadData = fs.existsSync(path.join(current, DATABASE));
    if (fs.existsSync(current)) await fs.promises.rename(current, backup);
    try {
      await fs.promises.rename(incoming, current);
    } catch (error) {
      if (fs.existsSync(backup)) await fs.promises.rename(backup, current);
      throw error;
    }
    return hadData ? backup : null;
  } finally {
    await fs.promises.rm(incoming, { recursive: true, force: true });
  }
}

export async function bringOver(window: BrowserWindow, engine: Engine): Promise<{ done: boolean; message: string }> {
  const picked = await dialog.showOpenDialog(window, { title: "Choose your old Plumb folder", properties: ["openDirectory", "showHiddenFiles"], buttonLabel: "Use this folder" });
  if (picked.canceled) return { done: false, message: "" };
  const source = findWorkspace(picked.filePaths[0]);
  if (!source) return { done: false, message: "That folder has no Plumb data. Choose the folder Plumb used to run from, or the .data folder inside it." };
  if (path.resolve(source) === path.resolve(workspaceDir())) return { done: false, message: "Plumb is already using that folder." };

  const { response } = await dialog.showMessageBox(window, {
    type: "question",
    message: "Use the data from this folder?",
    detail: `${source}\n\nIt will be copied, and the original stays as it is. Your current tables, chats and dashboards will be replaced, with a backup kept next to them.`,
    buttons: ["Copy and use it", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return { done: false, message: "" };

  await engine.stop();
  try {
    const backup = await replaceWorkspace(source, workspaceDir());
    return { done: true, message: backup ? `Done. Your previous data was kept in ${backup}` : "Done. Your data is here." };
  } catch (error) {
    log("app", error);
    const busy = ["EBUSY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "");
    return { done: false, message: busy ? "Those files are in use. Close the old Plumb first, then try again." : `The data could not be copied: ${error instanceof Error ? error.message : error}` };
  } finally {
    await engine.start().catch((error) => log("app", error));
  }
}
