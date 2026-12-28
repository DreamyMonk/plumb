import path from "node:path";
import type { EngineSettings } from "@shared/engine-protocol";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. The main process sets it when it starts the engine.`);
  return path.resolve(value);
}

/** The workspace folder: database, dashboards, chats and the masking key. */
export const DATA_DIR = required("PLUMB_DATA_DIR");

export const samplesDir = () => required("PLUMB_SAMPLES_DIR");

let settings: EngineSettings = { apiKey: null, kafkaUsername: null, kafkaPassword: null, ingestPort: 4780, ingestLan: false };

/** Settings arrive from the main process at start and whenever the user changes them. */
export function applySettings(next: EngineSettings): void {
  settings = next;
}

export const savedApiKey = () => settings.apiKey;

export const aiConfigured = () => Boolean(settings.apiKey || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

export const kafkaCredentials = () => ({
  username: settings.kafkaUsername ?? process.env.KAFKA_SASL_USERNAME ?? null,
  password: settings.kafkaPassword ?? process.env.KAFKA_SASL_PASSWORD ?? null,
});

export const ingestSettings = () => ({ port: settings.ingestPort, lan: settings.ingestLan });
