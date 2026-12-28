import type { AiCheck, AiProvider } from "./ai-providers";
import type { ImportProgress } from "./engine-protocol";
import type { ImportResult, LiveUpdate } from "./types";

// The contract between the screens and the desktop shell. The preload script implements
// it, and this is everything a screen can ask the computer to do.

export interface Preferences {
  /** Keep streams and alerts going in the tray after the window is closed. */
  keepRunning: boolean;
  /** Port for HTTP streams. */
  ingestPort: number;
  /** Accept stream data from other computers, not only this one. */
  ingestLan: boolean;
}

/** What the Settings screen sees. Secrets are write-only: only whether one is set comes back. */
export interface SettingsView extends Preferences {
  ai: AiView;
  kafkaCredentials: SecretState;
  /** False when this computer has no secure storage, so secrets last until the app closes. */
  canSaveSecrets: boolean;
  dataFolder: string;
  version: string;
}

export type SecretState = "saved" | "environment" | "none";

/** The AI service in use, and what is remembered for each of the others. */
export interface AiView {
  provider: AiProvider;
  models: Partial<Record<AiProvider, string>>;
  addresses: Partial<Record<AiProvider, string>>;
  keys: Record<AiProvider, SecretState>;
  /** Everything the chosen service needs has been entered. */
  ready: boolean;
}

export interface AiChoice {
  provider: AiProvider;
  model: string;
  /** Only for services whose address the user sets. */
  address?: string;
  /** Left out to keep the saved key. Null to remove it. */
  key?: string | null;
}

export interface PlumbBridge {
  importFiles(files: File[]): Promise<ImportResult>;
  onImportProgress(listener: (progress: ImportProgress) => void): () => void;
  onUpdate(listener: (update: LiveUpdate) => void): () => void;
  /** The menu or a notification asked to show a screen. */
  onNavigate(listener: (path: string) => void): () => void;
  settings: {
    get(): Promise<SettingsView>;
    update(patch: Partial<Preferences>): Promise<SettingsView>;
    /** Saves the choice, then tests the connection without running a model. */
    setAi(choice: AiChoice): Promise<{ settings: SettingsView; check: AiCheck }>;
    setKafkaCredentials(credentials: { username: string; password: string } | null): Promise<SettingsView>;
  };
  data: {
    openFolder(): Promise<void>;
    /** Replaces this workspace with one from an older Plumb folder. The current one is kept as a backup. */
    bringOver(): Promise<{ done: boolean; message: string }>;
  };
}

export const CHANNELS = {
  importFiles: "files:import",
  importProgress: "files:progress",
  update: "engine:update",
  navigate: "app:navigate",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  setAi: "settings:ai",
  setKafka: "settings:kafka",
  openFolder: "data:open-folder",
  bringOver: "data:bring-over",
} as const;

export const APP_SCHEME = "plumb";
export const APP_ORIGIN = `${APP_SCHEME}://app`;
