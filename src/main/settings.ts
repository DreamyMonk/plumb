import type { Preferences, SettingsView } from "@shared/desktop";
import type { EngineSettings } from "@shared/engine-protocol";
import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { settingsFile, workspaceDir } from "./paths";

export const DEFAULT_INGEST_PORT = 4780;

const preferences = z.object({
  keepRunning: z.boolean(),
  ingestPort: z.number().int().min(1024).max(65535),
  ingestLan: z.boolean(),
});
export const preferencesPatch = preferences.partial().strict();

const SECRETS = ["apiKey", "kafkaUsername", "kafkaPassword"] as const;
type SecretName = (typeof SECRETS)[number];

const stored = z.object({
  preferences: preferences.catch({ keepRunning: false, ingestPort: DEFAULT_INGEST_PORT, ingestLan: false }),
  /** Encrypted with a key held by the operating system, then base64. Never plain text. */
  secrets: z.partialRecord(z.enum(SECRETS), z.string()).catch({}),
  window: z.object({ width: z.number(), height: z.number(), maximized: z.boolean() }).optional().catch(undefined),
});
type Stored = z.infer<typeof stored>;

/** Linux without a keyring falls back to a fixed key, which protects nothing. */
function canSaveSecrets(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
}

export class SettingsStore {
  private data: Stored;
  private readonly secrets: Partial<Record<SecretName, string>> = {};

  constructor() {
    this.data = stored.parse(this.read() ?? { preferences: null, secrets: null });
    for (const name of SECRETS) {
      const encrypted = this.data.secrets[name];
      if (!encrypted) continue;
      try {
        this.secrets[name] = safeStorage.decryptString(Buffer.from(encrypted, "base64"));
      } catch {
        // Encrypted for another user or computer. The user enters it again.
        delete this.data.secrets[name];
      }
    }
  }

  private read(): unknown {
    try {
      return JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    } catch {
      return null; // First run, or a damaged file: start from the defaults.
    }
  }

  private save(): void {
    const file = settingsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  get preferences(): Preferences {
    return this.data.preferences;
  }

  get window() {
    return this.data.window;
  }

  saveWindow(window: NonNullable<Stored["window"]>): void {
    this.data.window = window;
    this.save();
  }

  update(patch: Partial<Preferences>): void {
    this.data.preferences = preferences.parse({ ...this.data.preferences, ...patch });
    this.save();
  }

  setSecrets(values: Partial<Record<SecretName, string | null>>): void {
    for (const [name, value] of Object.entries(values) as [SecretName, string | null][]) {
      delete this.data.secrets[name];
      delete this.secrets[name];
      if (!value) continue;
      this.secrets[name] = value;
      if (canSaveSecrets()) this.data.secrets[name] = safeStorage.encryptString(value).toString("base64");
    }
    this.save();
  }

  forEngine(): EngineSettings {
    return {
      apiKey: this.secrets.apiKey ?? null,
      kafkaUsername: this.secrets.kafkaUsername ?? null,
      kafkaPassword: this.secrets.kafkaPassword ?? null,
      ingestPort: this.preferences.ingestPort,
      ingestLan: this.preferences.ingestLan,
    };
  }

  view(): SettingsView {
    const { env } = process;
    return {
      ...this.preferences,
      apiKey: this.secrets.apiKey ? "saved" : env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN ? "environment" : "none",
      kafkaCredentials: this.secrets.kafkaPassword ? "saved" : env.KAFKA_SASL_PASSWORD ? "environment" : "none",
      canSaveSecrets: canSaveSecrets(),
      dataFolder: workspaceDir(),
      version: app.getVersion(),
    };
  }
}
