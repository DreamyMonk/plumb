import { CHANNELS, type PlumbBridge } from "@shared/desktop";
import { contextBridge, ipcRenderer, webUtils } from "electron";

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.off(channel, wrapped);
}

const bridge: PlumbBridge = {
  // Only files the user picked or dropped have a path here. A page can make its own File
  // object, but Electron gives that an empty path, so screens can't ask for any other file.
  importFiles: async (files) => {
    const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean);
    if (paths.length === 0) throw new Error("Plumb can only import files saved on this computer. Save the file first, then choose it.");
    return ipcRenderer.invoke(CHANNELS.importFiles, paths);
  },
  onImportProgress: (listener) => subscribe(CHANNELS.importProgress, listener),
  onUpdate: (listener) => subscribe(CHANNELS.update, listener),
  onNavigate: (listener) => subscribe(CHANNELS.navigate, listener),
  settings: {
    get: () => ipcRenderer.invoke(CHANNELS.settingsGet),
    update: (patch) => ipcRenderer.invoke(CHANNELS.settingsUpdate, patch),
    setApiKey: (key) => ipcRenderer.invoke(CHANNELS.setApiKey, key),
    setKafkaCredentials: (credentials) => ipcRenderer.invoke(CHANNELS.setKafka, credentials),
  },
  data: {
    openFolder: () => ipcRenderer.invoke(CHANNELS.openFolder),
    bringOver: () => ipcRenderer.invoke(CHANNELS.bringOver),
  },
};

contextBridge.exposeInMainWorld("plumb", bridge);
