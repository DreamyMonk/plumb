import path from "node:path";
import { defineConfig } from "vitest/config";

const src = (dir: string) => path.resolve(import.meta.dirname, "src", dir);

export default defineConfig({
  resolve: { alias: { "@shared": src("shared"), "@engine": src("engine"), "@main": src("main") } },
  test: { environment: "node", include: ["tests/**/*.test.ts"], globalSetup: ["tests/global-setup.ts"], setupFiles: ["tests/setup.ts"], testTimeout: 30000, hookTimeout: 60000 },
});
