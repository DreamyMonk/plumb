// The AI services Plumb can use. Shared by the Settings screen, the shell and the engine.

export const AI_PROVIDERS = ["anthropic", "openai", "gemini", "openrouter", "ollama", "lmstudio", "custom"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export interface ProviderInfo {
  label: string;
  /** Where requests go. Null when the user must enter an address. */
  address: string | null;
  /** The user may point it at another computer or port. */
  ownAddress: boolean;
  key: "required" | "optional";
  keyUrl?: string;
  /** Environment variables used when no key is saved. */
  envKeys: string[];
  /** Used until the user picks one. Null when only the user can know. */
  defaultModel: string | null;
  help: string;
}

export const PROVIDER_INFO: Record<AiProvider, ProviderInfo> = {
  anthropic: {
    label: "Anthropic (Claude)",
    address: "https://api.anthropic.com",
    ownAddress: false,
    key: "required",
    keyUrl: "https://platform.claude.com/settings/keys",
    envKeys: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
    defaultModel: "claude-sonnet-5-5",
    help: "Runs online. You pay Anthropic for what you use.",
  },
  openai: {
    label: "OpenAI (ChatGPT)",
    address: "https://api.openai.com/v1",
    ownAddress: false,
    key: "required",
    keyUrl: "https://platform.openai.com/api-keys",
    envKeys: ["OPENAI_API_KEY"],
    defaultModel: "gpt-6.1-terra",
    help: "Runs online. You pay OpenAI for what you use. This is separate from a ChatGPT subscription.",
  },
  gemini: {
    label: "Google (Gemini)",
    address: "https://generativelanguage.googleapis.com/v1beta/openai",
    ownAddress: false,
    key: "required",
    keyUrl: "https://aistudio.google.com/apikey",
    envKeys: ["GEMINI_API_KEY"],
    defaultModel: "gemini-3.8-flash",
    help: "Runs online. Google bills you, or limits you, according to your plan.",
  },
  openrouter: {
    label: "OpenRouter (hundreds of models)",
    address: "https://openrouter.ai/api/v1",
    ownAddress: false,
    key: "required",
    keyUrl: "https://openrouter.ai/settings/keys",
    envKeys: ["OPENROUTER_API_KEY"],
    defaultModel: null,
    help: "Runs online. One key for models from many companies. You pay OpenRouter for what you use.",
  },
  ollama: {
    label: "Ollama (on your computer)",
    address: "http://127.0.0.1:11434",
    ownAddress: true,
    key: "optional",
    envKeys: [],
    defaultModel: null,
    help: "Runs Llama, Qwen, Gemma and others on your own computer, free and offline. Start Ollama first. Small models make more mistakes.",
  },
  lmstudio: {
    label: "LM Studio (on your computer)",
    address: "http://127.0.0.1:1234/v1",
    ownAddress: true,
    key: "optional",
    envKeys: [],
    defaultModel: null,
    help: "Runs models on your own computer, free and offline. Start its server and load a model with a context length of at least 16,000.",
  },
  custom: {
    label: "Other (OpenAI-compatible)",
    address: null,
    ownAddress: true,
    key: "optional",
    envKeys: [],
    defaultModel: null,
    help: "Any service with an OpenAI-compatible chat completions API, such as vLLM, llama.cpp, Groq or Mistral. Enter the address up to and including /v1.",
  },
};

export interface ModelOption {
  id: string;
  label?: string;
}

/** The result of testing a connection. Testing never runs a model, so it costs nothing. */
export interface AiCheck {
  ok: boolean;
  message: string;
  models: ModelOption[];
}

function isPrivateHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (name === "localhost" || name === "::1" || name.endsWith(".localhost") || name.endsWith(".local")) return true;
  const parts = name.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Returns what is wrong with an address, or null. Keys and data must not cross the internet unencrypted. */
export function addressProblem(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "Enter a full address, such as http://127.0.0.1:11434.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "The address must start with http:// or https://.";
  if (url.username || url.password) return "Put the key in the API key box, not in the address.";
  if (url.search || url.hash) return "Remove everything after ? or # from the address.";
  if (url.protocol === "http:" && !isPrivateHost(url.hostname)) return "Use https:// for a service on the internet, so your key and data are encrypted.";
  return null;
}
