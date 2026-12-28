import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { PROVIDER_INFO, type AiCheck } from "@shared/ai-providers";
import { z } from "zod";
import { aiConfigured, aiKey, aiSettings } from "../config";
import { anthropicProvider } from "./providers/anthropic";
import { chatCompletionsProvider, geminiModels, openRouterModels, plainModels } from "./providers/chat-completions";
import { ollamaProvider } from "./providers/ollama";
import { openAiProvider } from "./providers/openai";
import { AiError, type Connection, type Provider } from "./providers/types";

const CHECK_TIMEOUT_MS = 20_000;

let current: { id: string; value: Provider } | null = null;

function connect(): Provider {
  const { provider, model } = aiSettings();
  const key = aiKey();
  const info = PROVIDER_INFO[provider];
  const connection: Connection = { label: info.label.replace(/ \(.*\)$/, ""), address: aiSettings().address, key, model };
  switch (provider) {
    case "anthropic":
      return anthropicProvider(aiSettings().key, model);
    case "openai":
      return openAiProvider(connection);
    case "ollama":
      return ollamaProvider(connection);
    case "gemini":
      return chatCompletionsProvider(connection, (signal) => geminiModels(connection, signal));
    case "openrouter":
      return chatCompletionsProvider(connection, (signal) => openRouterModels(connection, signal));
    case "lmstudio":
    case "custom":
      return chatCompletionsProvider({ ...connection, label: provider === "custom" ? "The AI service" : connection.label }, (signal) => plainModels(connection, signal));
  }
}

/** The AI service chosen in Settings. */
export function aiProvider(): Provider {
  if (!aiConfigured()) throw new AiError("Set up the AI in Settings first.");
  const id = JSON.stringify(aiSettings());
  if (current?.id !== id) current = { id, value: connect() };
  return current.value;
}

/** Names the service and model a message came from, so its private parts return only there. */
export const aiOrigin = () => [aiSettings().provider, aiSettings().address, aiSettings().model].join("|");

/** Tests the connection by listing models. No model runs, so it costs nothing. */
export async function checkAi(): Promise<AiCheck> {
  const { model, address } = aiSettings();
  if (!address) return { ok: false, message: "Enter the service's address.", models: [] };
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  try {
    const provider = connect();
    const models = await provider.models(signal);
    if (models.length === 0) return { ok: false, message: aiSettings().provider === "ollama" ? "Ollama is running but has no models yet. Get one first, for example with: ollama pull llama3.2" : "Connected, but the service lists no models.", models };
    if (!model) return { ok: false, message: "Connected. Now choose a model.", models };
    // Ollama treats a name without a tag as its latest version.
    if (!models.some((m) => m.id === model || m.id === `${model}:latest`)) return { ok: false, message: `Connected, but the service doesn't list "${model}". Choose another model.`, models };
    const problem = await provider.modelProblem?.(signal);
    return problem ? { ok: false, message: problem, models } : { ok: true, message: `Connected. ${model} is ready.`, models };
  } catch (error) {
    return { ok: false, message: signal.aborted ? "The service took too long to answer." : aiErrorMessage(error), models: [] };
  }
}

/** JSON Schema for tool inputs and structured outputs. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...json } = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  return json;
}

export function aiErrorMessage(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) {
    return "The AI service rejected the API key. Check it in Settings.";
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return "This API key does not have access to the chosen model.";
  }
  if (error instanceof Anthropic.NotFoundError) {
    return "The chosen model isn't available for this account. Pick another in Settings.";
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "The AI service's rate limit was reached. Wait a moment and try again.";
  }
  if (error instanceof Anthropic.BadRequestError) {
    return `The AI service could not process this request: ${error.message}`;
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return "Could not reach the AI service. Check your internet connection.";
  }
  if (error instanceof Anthropic.APIError) {
    return `The AI service returned an error (${error.status ?? "unknown"}). Try again in a moment.`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Finds the JSON in an answer that may wrap it in Markdown, thinking or a sentence. */
export function extractJson(answer: string): unknown {
  const text = answer.replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
}

interface StructuredRequest<T extends z.ZodType> {
  system: string;
  prompt: string;
  schema: T;
  effort: "low" | "medium";
  signal?: AbortSignal;
}

/** One model call that returns validated JSON. A wrong answer gets one chance to be corrected. */
export async function structured<T extends z.ZodType>({ system, prompt, schema, effort, signal }: StructuredRequest<T>): Promise<z.infer<T>> {
  const provider = aiProvider();
  // The SDK helper strips constraints structured outputs reject, such as the
  // minimum and maximum that z.int() adds.
  const json = betaZodOutputFormat(schema).schema as Record<string, unknown>;
  const read = (answer: string) => schema.parse(extractJson(answer));
  const answer = await provider.json({ system, prompt, schema: json, effort, signal });
  try {
    return read(answer);
  } catch (error) {
    const problem = error instanceof z.ZodError ? error.issues.slice(0, 8).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : "it was not valid JSON";
    const again = await provider.json({ system, prompt: `${prompt}\n\nYour last answer could not be used (${problem}). It was:\n${answer.slice(0, 8000)}\n\nAnswer again, correctly.`, schema: json, effort, signal });
    try {
      return read(again);
    } catch (cause) {
      throw new AiError("The model's answer didn't have the right form. Try again, or choose a larger model in Settings.", { cause });
    }
  }
}
