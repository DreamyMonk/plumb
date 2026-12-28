import { app, Menu, shell, type MenuItemConstructorOptions } from "electron";
import path from "node:path";
import { logFile } from "./paths";

const REPOSITORY = "https://github.com/DreamyMonk/plumb";

export function setMenu(openSettings: () => void): void {
  const isMac = process.platform === "darwin";
  const settings: MenuItemConstructorOptions = { label: "Settings", accelerator: "CmdOrCtrl+,", click: openSettings };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ label: app.name, submenu: [{ role: "about" }, { type: "separator" }, settings, { type: "separator" }, { role: "hide" }, { role: "quit" }] } as MenuItemConstructorOptions] : []),
    { label: "File", submenu: isMac ? [{ role: "close" }] : [settings, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions]),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      label: "Help",
      submenu: [
        { label: "Plumb on GitHub", click: () => void shell.openExternal(REPOSITORY) },
        { label: "Report a problem", click: () => void shell.openExternal(`${REPOSITORY}/issues`) },
        { label: "Open the log folder", click: () => void shell.openPath(path.dirname(logFile())) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
