import { APP_ORIGIN } from "@shared/desktop";
import { app, BrowserWindow, nativeTheme, session, shell } from "electron";
import path from "node:path";
import { log } from "./log";
import { resource } from "./paths";
import type { SettingsStore } from "./settings";

const MAX_PAGE_RELOADS = 3;

const isApp = (url: string) => url.startsWith(`${APP_ORIGIN}/`);

/** Applies to every page the app ever opens. */
export function lockDownWebContents(): void {
  // No screen needs a camera, a microphone, location or anything else a site can ask for,
  // except writing to the clipboard for the Copy buttons.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === "clipboard-sanitized-write"));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");

  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-navigate", (event) => {
      if (!isApp(event.url)) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    // Links in chat answers open in the user's browser, never inside the app.
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
  });
}

export function createWindow(settings: SettingsStore): BrowserWindow {
  const saved = settings.window;
  const window = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 840,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "Plumb",
    icon: process.platform === "darwin" ? undefined : resource("icon.png"),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#131312" : "#f6f6f3",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (saved?.maximized) window.maximize();
  window.once("ready-to-show", () => window.show());
  window.on("close", () => {
    const { width, height } = window.getNormalBounds();
    settings.saveWindow({ width, height, maximized: window.isMaximized() });
  });
  // The engine and its data live in another process, so a fresh page loses nothing.
  let crashes = 0;
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit" || window.isDestroyed()) return;
    log("app", `The window's page stopped (${reason}).`);
    if (++crashes <= MAX_PAGE_RELOADS) window.webContents.reload();
  });
  void window.loadURL(`${APP_ORIGIN}/`);
  return window;
}
