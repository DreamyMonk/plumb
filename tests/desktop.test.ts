import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "plumb-desktop-"));
const vault = { available: true };
vi.mock("electron", () => ({
  app: { getPath: () => root, getAppPath: () => root, getVersion: () => "1.2.3", isPackaged: false },
  dialog: {},
  safeStorage: {
    isEncryptionAvailable: () => vault.available,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (text: string) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
    decryptString: (data: Buffer) => {
      if (data[0] === 0) throw new Error("wrong user");
      return Buffer.from([...data].map((b) => b ^ 0x5a)).toString();
    },
  },
}));
const { PROVIDER_INFO } = await import("@shared/ai-providers");
const { SettingsStore, DEFAULT_INGEST_PORT, aiChoice, preferencesPatch } = await import("@main/settings");
const { findWorkspace, replaceWorkspace } = await import("@main/bring-over");
const file = path.join(root, "settings.json");
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("settings", () => {
  beforeEach(() => {
    vault.available = true;
    fs.rmSync(file, { force: true });
  });

  it("starts with safe defaults", () => {
    expect(new SettingsStore().preferences).toEqual({ keepRunning: false, ingestPort: DEFAULT_INGEST_PORT, ingestLan: false });
  });

  it("saves the key encrypted, gives it to the engine and never to the screens", () => {
    const store = new SettingsStore();
    store.setSecrets({ apiKey: "sk-secret-value" });
    expect(fs.readFileSync(file, "utf8")).not.toContain("sk-secret-value");
    const again = new SettingsStore();
    expect(again.forEngine().ai.key).toBe("sk-secret-value");
    expect(again.view().ai.keys.anthropic).toBe("saved");
    expect(JSON.stringify(again.view())).not.toContain("sk-secret-value");
    again.setSecrets({ apiKey: null });
    expect(new SettingsStore().forEngine().ai.key).toBeNull();
  });

  it("keeps secrets off the disk when they can't be encrypted", () => {
    vault.available = false;
    const store = new SettingsStore();
    store.setSecrets({ apiKey: "sk-secret-value" });
    expect(store.forEngine().ai.key).toBe("sk-secret-value");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).secrets).toEqual({});
  });

  it("survives a damaged file and secrets from another computer", () => {
    fs.writeFileSync(file, "{not json");
    expect(new SettingsStore().preferences.ingestPort).toBe(DEFAULT_INGEST_PORT);
    fs.writeFileSync(file, JSON.stringify({ preferences: { keepRunning: true, ingestPort: 5000, ingestLan: false }, secrets: { apiKey: Buffer.from([0, 1]).toString("base64") } }));
    const store = new SettingsStore();
    expect(store.preferences).toMatchObject({ keepRunning: true, ingestPort: 5000 });
    expect(store.forEngine().ai.key).toBeNull();
  });

  it("remembers a model and key for each AI service", () => {
    const store = new SettingsStore();
    expect(store.forEngine().ai).toEqual({ provider: "anthropic", model: PROVIDER_INFO.anthropic.defaultModel, address: PROVIDER_INFO.anthropic.address, key: null });
    store.setAi({ provider: "openrouter", model: "vendor/model", key: "or-secret" });
    store.setAi({ provider: "ollama", model: "llama3.2", address: "http://127.0.0.1:11434" });
    expect(store.forEngine().ai).toEqual({ provider: "ollama", model: "llama3.2", address: "http://127.0.0.1:11434", key: null });
    expect(store.view().ai).toMatchObject({ ready: true, keys: { openrouter: "saved", ollama: "none" } });
    store.setAi({ provider: "openrouter", model: "vendor/model" });
    expect(new SettingsStore().forEngine().ai).toMatchObject({ provider: "openrouter", model: "vendor/model", key: "or-secret" });
    expect(fs.readFileSync(file, "utf8")).not.toContain("or-secret");
  });

  it("never sends a key to a different address than it was entered for", () => {
    const store = new SettingsStore();
    store.setAi({ provider: "custom", model: "m", address: "https://one.example/v1", key: "secret" });
    store.setAi({ provider: "custom", model: "m2", address: "https://one.example/v2" });
    expect(store.forEngine().ai.key).toBe("secret");
    store.setAi({ provider: "custom", model: "m2", address: "https://two.example/v1" });
    expect(store.forEngine().ai.key).toBeNull();
    // Services with a fixed address ignore one from a screen.
    store.setAi({ provider: "openai", model: "m", address: "https://two.example/v1", key: "k" });
    expect(store.forEngine().ai.address).toBe(PROVIDER_INFO.openai.address);
    expect(aiChoice.safeParse({ provider: "custom", model: "m", address: "http://two.example/v1" }).success).toBe(false);
  });

  it("refuses settings that don't exist or don't fit", () => {
    expect(preferencesPatch.safeParse({ ingestPort: 80 }).success).toBe(false);
    expect(preferencesPatch.safeParse({ dataFolder: "C:/" }).success).toBe(false);
  });
});

describe("bringing over an older workspace", () => {
  const old = path.join(root, "old-plumb", ".data");
  const current = path.join(root, "workspace");
  beforeEach(() => {
    for (const dir of [old, current, ...fs.readdirSync(root).filter((n) => n.startsWith("workspace")).map((n) => path.join(root, n))]) fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(old, "imports", "abc"), { recursive: true });
    fs.mkdirSync(path.join(old, "chats"), { recursive: true });
    fs.writeFileSync(path.join(old, "workspace.duckdb"), "old data");
    fs.writeFileSync(path.join(old, "privacy.key"), "k");
    fs.writeFileSync(path.join(old, "chats", "1.json"), "{}");
    fs.writeFileSync(path.join(old, "imports", "abc", "left.csv"), "x");
  });

  it("finds the data in the project folder or the data folder", () => {
    expect(findWorkspace(path.dirname(old))).toBe(old);
    expect(findWorkspace(old)).toBe(old);
    expect(findWorkspace(os.tmpdir())).toBeNull();
  });

  it("copies everything but half-finished imports, and backs up what was there", async () => {
    fs.mkdirSync(current);
    fs.writeFileSync(path.join(current, "workspace.duckdb"), "current data");
    const backup = await replaceWorkspace(old, current);
    expect(fs.readFileSync(path.join(current, "workspace.duckdb"), "utf8")).toBe("old data");
    expect(fs.existsSync(path.join(current, "chats", "1.json"))).toBe(true);
    expect(fs.existsSync(path.join(current, "imports"))).toBe(false);
    expect(fs.readFileSync(path.join(backup!, "workspace.duckdb"), "utf8")).toBe("current data");
    expect(fs.readFileSync(path.join(old, "workspace.duckdb"), "utf8")).toBe("old data");
  });

  it("changes nothing when the copy fails", async () => {
    fs.mkdirSync(current);
    fs.writeFileSync(path.join(current, "workspace.duckdb"), "current data");
    await expect(replaceWorkspace(path.join(root, "nowhere"), current)).rejects.toThrow();
    expect(fs.readFileSync(path.join(current, "workspace.duckdb"), "utf8")).toBe("current data");
  });
});
