import { CHANNELS } from "@shared/desktop";
import type { FromEngine } from "@shared/engine-protocol";
import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, Tray } from "electron";
import { Engine } from "./engine-process";
import { registerIpc } from "./ipc";
import { log } from "./log";
import { setMenu } from "./menu";
import { logFile, resource } from "./paths";
import { handleScheme, registerScheme } from "./protocol";
import { SettingsStore } from "./settings";
import { createWindow, lockDownWebContents } from "./window";

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function run(): void {
  const settings = new SettingsStore();
  const engine = new Engine(() => settings.forEngine());

  const openWindow = (path?: string) => {
    if (!window || window.isDestroyed()) {
      window = createWindow(settings);
      window.on("close", (event) => {
        if (quitting || !settings.preferences.keepRunning) return;
        event.preventDefault();
        window?.hide();
        showTray();
      });
      window.on("closed", () => (window = null));
    }
    if (window.isMinimized()) window.restore();
    if (window.webContents.isLoading()) window.webContents.once("did-finish-load", () => path && goTo(path));
    else {
      window.show();
      if (path) goTo(path);
    }
    window.focus();
  };

  const goTo = (path: string) => window?.webContents.send(CHANNELS.navigate, path);

  const showTray = () => {
    if (tray) return;
    tray = new Tray(nativeImage.createFromPath(resource("icon.png")).resize({ width: 16, height: 16 }));
    tray.setToolTip("Plumb is still running for your streams and alerts");
    tray.setContextMenu(Menu.buildFromTemplate([{ label: "Open Plumb", click: () => openWindow() }, { type: "separator" }, { label: "Quit", click: () => app.quit() }]));
    tray.on("click", () => openWindow());
  };

  engine.on("message", (message: FromEngine) => {
    if (message.type === "import-progress") window?.webContents.send(CHANNELS.importProgress, message.progress);
    if (message.type !== "update") return;
    window?.webContents.send(CHANNELS.update, message.update);
    const { alert } = message.update;
    // The app shows its own notice when it's in front.
    if (alert && !window?.isFocused() && Notification.isSupported()) {
      const notice = new Notification({ title: `${alert.status === "firing" ? "Alert" : "Cleared"}: ${alert.name}`, body: alert.message });
      notice.on("click", () => openWindow("/alerts"));
      notice.show();
    }
  });

  engine.on("dead", (reason) => {
    dialog.showErrorBox("Plumb's engine stopped", `${reason} Your data is safe. Restart Plumb, and if it happens again, attach this log to a problem report:\n\n${logFile()}`);
  });

  handleScheme(engine);
  lockDownWebContents();
  registerIpc(engine, settings);
  setMenu(() => openWindow("/settings"));
  engine.start().catch((error) => {
    dialog.showErrorBox("Plumb could not open its data", `${error instanceof Error ? error.message : error}\n\nIf another copy of Plumb is open, close it and try again.`);
  });
  openWindow();

  app.on("second-instance", () => openWindow());
  app.on("activate", () => openWindow());
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  let closed = false;
  app.on("before-quit", () => (quitting = true));
  app.on("will-quit", (event) => {
    if (closed) return;
    event.preventDefault(); // Until the database is saved and closed.
    void engine.stop().finally(() => {
      closed = true;
      app.quit();
    });
  });
}

process.on("uncaughtException", (error) => log("app", error));
process.on("unhandledRejection", (error) => log("app", error));

app.setAppUserModelId("io.github.dreamymonk.plumb");
registerScheme();
// One copy at a time: the database allows only one, and a second launch means "show me the app".
if (app.requestSingleInstanceLock()) void app.whenReady().then(run);
else app.quit();
