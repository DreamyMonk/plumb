import type { AiCheck } from "@shared/ai-providers";
import { APP_ORIGIN, CHANNELS } from "@shared/desktop";
import type { ImportResult } from "@shared/types";
import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { z } from "zod";
import { bringOver } from "./bring-over";
import type { Engine } from "./engine-process";
import { workspaceDir } from "./paths";
import { aiChoice, preferencesPatch, type SettingsStore } from "./settings";

/** Registers a handler that answers only Plumb's own top-level page, with checked input. */
function handle<T extends z.ZodType>(channel: string, schema: T, run: (input: z.infer<T>, window: BrowserWindow) => unknown): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, input: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || event.senderFrame !== event.sender.mainFrame || !event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error("Not allowed.");
    return run(schema.parse(input), window);
  });
}

const nothing = z.undefined();
const secret = z.string().trim().min(1).max(4000);

export function registerIpc(engine: Engine, settings: SettingsStore): void {
  handle(CHANNELS.importFiles, z.array(z.string().refine(path.isAbsolute)).min(1).max(1000), (paths) => engine.call<ImportResult>("import-files", { paths }));

  handle(CHANNELS.settingsGet, nothing, () => settings.view());

  handle(CHANNELS.settingsUpdate, preferencesPatch, (patch) => {
    settings.update(patch);
    engine.applySettings();
    return settings.view();
  });

  handle(CHANNELS.setAi, aiChoice, async (choice) => {
    settings.setAi(choice);
    engine.applySettings();
    const check = await engine.call<AiCheck>("check-ai", {});
    return { settings: settings.view(), check };
  });

  handle(CHANNELS.setKafka, z.object({ username: secret, password: secret }).nullable(), (credentials) => {
    settings.setSecrets({ kafkaUsername: credentials?.username ?? null, kafkaPassword: credentials?.password ?? null });
    engine.applySettings();
    return settings.view();
  });

  handle(CHANNELS.openFolder, nothing, async () => {
    await shell.openPath(workspaceDir());
  });

  handle(CHANNELS.bringOver, nothing, (_input, window) => bringOver(window, engine));
}
