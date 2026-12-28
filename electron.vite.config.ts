import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import path from "node:path";

const src = (dir: string) => path.resolve(import.meta.dirname, "src", dir);
const DEV_PORT = 5173;

export default defineConfig({
  main: {
    resolve: { alias: { "@shared": src("shared"), "@engine": src("engine") } },
    // Two programs: the app itself, and the engine it starts in a separate process.
    build: { rollupOptions: { input: { index: src("main/index.ts"), engine: src("engine/index.ts") } } },
  },
  preload: {
    resolve: { alias: { "@shared": src("shared") } },
  },
  renderer: {
    root: src("renderer"),
    resolve: { alias: { "@shared": src("shared"), "@": src("renderer/src") } },
    plugins: [react(), tailwindcss()],
    server: { host: "127.0.0.1", port: DEV_PORT, strictPort: true, hmr: { protocol: "ws", host: "127.0.0.1", port: DEV_PORT } },
    build: { minify: true, license: { fileName: "third-party-licenses.txt" }, rollupOptions: { input: src("renderer/index.html") } },
  },
});
