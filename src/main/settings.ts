import { addressProblem, AI_PROVIDERS, PROVIDER_INFO, type AiProvider } from "@shared/ai-providers";
import type { AiChoice, AiView, Preferences, SecretState, SettingsView } from "@shared/desktop";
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

const providerName = z.enum(AI_PROVIDERS);
const perProvider = z.partialRecord(providerName, z.string());

/** What a screen may ask for when it sets up the AI. */
export const aiChoice = z
  .object({
    provider: providerName,
    model: z.string().trim().max(200),
    address: z.string().trim().max(500).optional(),
    key: z.string().trim().min(1).max(4000).nullable().optional(),
  })
  .strict()
  .superRefine(({ provider, address }, context) => {
    const problem = address && PROVIDER_INFO[provider].ownAddress ? addressProblem(address) : null;
    if (problem) context.addIssue({ code: "custom", path: ["address"], message: problem });
  });

const SECRETS = ["apiKey", "openaiKey", "geminiKey", "openrouterKey", "ollamaKey", "lmstudioKey", "customKey", "kafkaUsername", "kafkaPassword"] as const;
type SecretName = (typeof SECRETS)[number];

/** Anthropic's key came first, and keeps its plain name so saved ones still work. */
const keyName = (provider: AiProvider): SecretName => (provider === "anthropic" ? "apiKey" : `${provider}Key`);

const origin = (address: string | undefined) => {
  try {
    return new URL(address ?? "").origin;
  } catch {
    return "";
  }
};

const stored = z.object({
  preferences: preferences.catch({ keepRunning: false, ingestPort: DEFAULT_INGEST_PORT, ingestLan: false }),
  ai: z.object({ provider: providerName, models: perProvider, addresses: perProvider }).catch({ provider: "anthropic", models: {}, addresses: {} }),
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
    this.data = stored.parse(this.read() ?? { preferences: null, ai: null, secrets: null });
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

  private aiFor(provider: AiProvider): { model: string; address: string } {
    const info = PROVIDER_INFO[provider];
    const own = info.ownAddress ? this.data.ai.addresses[provider] : undefined;
    return { model: this.data.ai.models[provider] ?? info.defaultModel ?? "", address: own || info.address || "" };
  }

  setAi({ provider, model, address, key }: AiChoice): void {
    const { ai } = this.data;
    const before = this.aiFor(provider).address;
    ai.provider = provider;
    if (model) ai.models[provider] = model;
    else delete ai.models[provider];
    if (PROVIDER_INFO[provider].ownAddress && address !== undefined) {
      if (address) ai.addresses[provider] = address;
      else delete ai.addresses[provider];
    }
    // A key is for one service. It must not be sent to a different address later.
    const moved = origin(before) !== origin(this.aiFor(provider).address);
    if (key !== undefined || moved) this.setSecrets({ [keyName(provider)]: key ?? null });
    else this.save();
  }

  private keyState(provider: AiProvider): SecretState {
    if (this.secrets[keyName(provider)]) return "saved";
    return PROVIDER_INFO[provider].envKeys.some((name) => process.env[name]) ? "environment" : "none";
  }

  private aiView(): AiView {
    const { provider, models, addresses } = this.data.ai;
    const { model, address } = this.aiFor(provider);
    const keys = Object.fromEntries(AI_PROVIDERS.map((name) => [name, this.keyState(name)])) as AiView["keys"];
    const ready = Boolean(model && address && (PROVIDER_INFO[provider].key === "optional" || keys[provider] !== "none"));
    return { provider, models, addresses, keys, ready };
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
      ai: { provider: this.data.ai.provider, ...this.aiFor(this.data.ai.provider), key: this.secrets[keyName(this.data.ai.provider)] ?? null },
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
      ai: this.aiView(),
      kafkaCredentials: this.secrets.kafkaPassword ? "saved" : env.KAFKA_SASL_PASSWORD ? "environment" : "none",
      canSaveSecrets: canSaveSecrets(),
      dataFolder: workspaceDir(),
      version: app.getVersion(),
    };
  }
}
