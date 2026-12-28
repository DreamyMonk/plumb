import { app } from "electron";
import path from "node:path";

export const workspaceDir = () => path.join(app.getPath("userData"), "workspace");
export const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
export const logFile = () => path.join(app.getPath("userData"), "logs", "plumb.log");

/** Files shipped beside the app: sample data and icons. */
export const resource = (...parts: string[]) => path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "resources"), ...parts);
export const rendererDir = () => path.join(__dirname, "../renderer");
