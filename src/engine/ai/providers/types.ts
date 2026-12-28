import type { AiCheck, ModelOption } from "@shared/ai-providers";

// Every AI service speaks its own dialect. The rest of the engine uses only these types.

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  /** The model wrote arguments that aren't valid JSON. */
  invalid?: boolean;
}

export interface ToolResult {
  id: string;
  name: string;
  content: string;
  isError: boolean;
}

/** One entry of a conversation, in a form any service's messages can be built from. */
export type Turn =
  | { role: "user"; texts: string[] }
  | {
      role: "assistant";
      text: string;
      calls: ToolCall[];
      /** The service's own message, which may hold signed reasoning that must return unchanged. */
      raw: unknown;
      /** Which service, model and prompt made `raw`. It is replayed only to the same one. */
      origin: string;
    }
  | { role: "tool"; results: ToolResult[] };

export interface StepRequest {
  system: string;
  tools: ToolSpec[];
  turns: Turn[];
  origin: string;
  signal: AbortSignal;
  onText: (delta: string) => void;
  /** Short notes on what the model is doing between tools. Not every service has them. */
  onProgress: (delta: string) => void;
}

export interface StepResult {
  text: string;
  calls: ToolCall[];
  raw: unknown;
  /** `length`: cut off at the output limit. `continue`: the service paused and wants another request. */
  stop: "done" | "length" | "continue";
}

export interface JsonRequest {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  effort: "low" | "medium";
  signal?: AbortSignal;
}

export interface Provider {
  model: string;
  step(request: StepRequest): Promise<StepResult>;
  /** One answer that should be JSON matching the schema. The caller checks it. */
  json(request: JsonRequest): Promise<string>;
  /** Proves the key and address work, without running a model. */
  models(signal: AbortSignal): Promise<ModelOption[]>;
  /** Extra checks on the chosen model. Returns a problem to show, or null. */
  modelProblem?(signal: AbortSignal): Promise<string | null>;
}

export interface Connection {
  label: string;
  address: string;
  key: string | null;
  model: string;
}

export type { AiCheck };

/** An error whose message is written for the user. */
export class AiError extends Error {}

export class RefusalError extends AiError {
  constructor(category?: string | null) {
    super(`The AI declined this request${category ? ` (${category})` : ""}. Try rephrasing it.`);
  }
}

export const CUT_OFF = "The AI's response was cut off. Try fewer tables or a narrower question.";
export const NO_TOOLS = (model: string) => `${model} can't use tools, which chat needs to query your data. Choose another model in Settings.`;

/** Reads arguments a model wrote. Unusable ones are reported back to it rather than failing the chat. */
export function parseArguments(text: string): { input: unknown; invalid?: boolean } {
  try {
    const input: unknown = JSON.parse(text.trim() || "{}");
    return typeof input === "object" && input !== null && !Array.isArray(input) ? { input } : { input: {}, invalid: true };
  } catch {
    return { input: {}, invalid: true };
  }
}

/** Drops the ±2^53 limits zod adds to whole numbers, which some services reject. */
export function plainSchema<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(plainSchema) as T;
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key, value]) => !((key === "minimum" || key === "maximum") && Math.abs(Number(value)) === Number.MAX_SAFE_INTEGER))
      .map(([key, value]) => [key, plainSchema(value)]),
  ) as T;
}

export const jsonInstructions = (schema: Record<string, unknown>) =>
  `Answer with one JSON object and nothing else: no Markdown and no explanation. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
