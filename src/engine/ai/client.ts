import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { savedApiKey } from "../config";

export const MODEL = "claude-sonnet-5-5";

// fallbacks: "default" retries a safety-classifier decline on the model Anthropic
// recommends for that category. Benign data can occasionally trip a classifier, and
// a retry beats a dead end in the middle of an analysis.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
// Sonnet 5.5 puts longer between-tool notes in thinking blocks; this surfaces them.
const THINKING_UPDATES_BETA = "thinking-display-updates-2026-08-18";

export const CHAT_BETAS = [FALLBACK_BETA, THINKING_UPDATES_BETA];

let client: { key: string | null; value: Anthropic } | null = null;

/** The client for the key saved in Settings, or for ANTHROPIC_API_KEY when none is saved. */
export function anthropic(): Anthropic {
  const key = savedApiKey();
  if (!client || client.key !== key) client = { key, value: key ? new Anthropic({ apiKey: key }) : new Anthropic() };
  return client.value;
}

/** Checks the key with a request that uses no tokens, so it costs nothing. */
export async function checkApiKey(): Promise<{ ok: boolean; message: string }> {
  try {
    await anthropic().models.retrieve(MODEL, {}, { timeout: 15_000, maxRetries: 1 });
    return { ok: true, message: "Your API key works." };
  } catch (error) {
    return { ok: false, message: aiErrorMessage(error) };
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
    return "This API key does not have access to the AI model Plumb uses.";
  }
  if (error instanceof Anthropic.NotFoundError) {
    return "The AI model Plumb uses isn't available for this account.";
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
  const message = error instanceof Error ? error.message : String(error);
  if (/authentication method|apiKey|authToken/i.test(message)) {
    return "Add your API key in Settings to use the AI.";
  }
  return message;
}

export class RefusalError extends Error {
  constructor(category?: string | null) {
    super(`The AI declined this request${category ? ` (${category})` : ""}. Try rephrasing it.`);
  }
}

export function assertUsable(message: BetaMessage): void {
  if (message.stop_reason === "refusal") throw new RefusalError(message.stop_details?.category);
}

interface StructuredRequest<T extends z.ZodType> {
  system: string;
  prompt: string;
  schema: T;
  effort: "low" | "medium";
  signal?: AbortSignal;
}

/** One model call that returns validated JSON. */
export async function structured<T extends z.ZodType>({ system, prompt, schema, effort, signal }: StructuredRequest<T>): Promise<z.infer<T>> {
  const stream = anthropic().beta.messages.stream(
    {
      model: MODEL,
      max_tokens: 32000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      system,
      messages: [{ role: "user", content: prompt }],
      // The SDK helper strips constraints structured outputs reject, such as the
      // minimum and maximum that z.int() adds.
      output_config: { effort, format: { type: "json_schema", schema: betaZodOutputFormat(schema).schema } },
    },
    { signal },
  );
  const message = await stream.finalMessage();
  assertUsable(message);
  if (message.stop_reason === "max_tokens") throw new Error("The AI's response was cut off. Try fewer tables.");
  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  return schema.parse(JSON.parse(text));
}
