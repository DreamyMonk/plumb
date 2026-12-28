import path from "node:path";
import { PROVIDER_INFO } from "@shared/ai-providers";
import type { EngineSettings } from "@shared/engine-protocol";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. The main process sets it when it starts the engine.`);
  return path.resolve(value);
}

/** The workspace folder: database, dashboards, chats and the masking key. */
export const DATA_DIR = required("PLUMB_DATA_DIR");

export const samplesDir = () => required("PLUMB_SAMPLES_DIR");

let settings: EngineSettings = { ai: { provider: "anthropic", model: "", address: "", key: null }, kafkaUsername: null, kafkaPassword: null, ingestPort: 4780, ingestLan: false };

/** Settings arrive from the main process at start and whenever the user changes them. */
export function applySettings(next: EngineSettings): void {
  settings = next;
}

export const aiSettings = () => settings.ai;

/** The key saved in Settings, or one from the environment when none is saved. */
export const aiKey = () => settings.ai.key ?? PROVIDER_INFO[settings.ai.provider].envKeys.map((name) => process.env[name]).find(Boolean) ?? null;

export function aiConfigured(): boolean {
  const { provider, model, address } = settings.ai;
  return Boolean(model && address && (PROVIDER_INFO[provider].key === "optional" || aiKey()));
}

export const kafkaCredentials = () => ({
  username: settings.kafkaUsername ?? process.env.KAFKA_SASL_USERNAME ?? null,
  password: settings.kafkaPassword ?? process.env.KAFKA_SASL_PASSWORD ?? null,
});

export const ingestSettings = () => ({ port: settings.ingestPort, lan: settings.ingestLan });
