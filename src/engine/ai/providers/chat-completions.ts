import type { ModelOption } from "@shared/ai-providers";
import { randomUUID } from "node:crypto";
import { AiHttpError, call, events, explain, getJson } from "./http";
import { AiError, CUT_OFF, jsonInstructions, parseArguments, plainSchema, RefusalError, type Connection, type JsonRequest, type Provider, type StepRequest, type StepResult, type ToolCall, type Turn } from "./types";

// The chat completions format, which Gemini, OpenRouter, LM Studio and most other
// services and local servers understand.

interface CallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
  /** Gemini's signed thoughts live here and must be sent back unchanged. */
  [extra: string]: unknown;
}

type ReasoningDetail = Record<string, unknown> & { type?: string; index?: number };

interface Chunk {
  choices?: { delta?: { content?: string | null; refusal?: string | null; tool_calls?: CallDelta[]; reasoning_details?: ReasoningDetail[] }; finish_reason?: string | null }[];
  error?: { message?: string; code?: number | string };
}

interface WireCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  [extra: string]: unknown;
}

/** Tool calls arrive in pieces. Some services give every call the same index, so a new id also starts one. */
function addCall(calls: { index: number; wire: WireCall }[], delta: CallDelta): void {
  const { index = calls.at(-1)?.index ?? 0, id, type: _type, function: fn, ...extra } = delta;
  let entry = calls.findLast((c) => c.index === index);
  if (!entry || (id && entry.wire.id !== id && fn?.name)) {
    entry = { index, wire: { id: id || `call_${randomUUID()}`, type: "function", function: { name: "", arguments: "" } } };
    calls.push(entry);
  }
  if (fn?.name && !entry.wire.function.name) entry.wire.function.name = fn.name;
  entry.wire.function.arguments += fn?.arguments ?? "";
  Object.assign(entry.wire, extra);
}

/** Pieces of one reasoning block share an index and type. The whole must go back as it came. */
function addReasoning(details: ReasoningDetail[], piece: ReasoningDetail): void {
  const last = details.at(-1);
  if (!last || last.type !== piece.type || last.index !== piece.index) return void details.push({ ...piece });
  for (const [name, value] of Object.entries(piece)) {
    if (["text", "summary", "data"].includes(name) && typeof value === "string" && typeof last[name] === "string") last[name] += value;
    else if (value !== null && value !== undefined) last[name] = value;
  }
}

function toMessages(system: string, turns: Turn[], origin: string): unknown[] {
  return [
    { role: "system", content: system },
    ...turns.flatMap((turn): unknown[] => {
      if (turn.role === "user") return [{ role: "user", content: turn.texts.join("\n\n") }];
      if (turn.role === "tool") return turn.results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.isError ? `Error: ${r.content}` : r.content }));
      if (turn.raw && turn.origin === origin) return [turn.raw];
      const calls = turn.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } }));
      return [{ role: "assistant", content: turn.text || (calls.length ? null : "(no answer)"), ...(calls.length ? { tool_calls: calls } : {}) }];
    }),
  ];
}

export function chatCompletionsProvider(connection: Connection, listModels: (signal: AbortSignal) => Promise<ModelOption[]>): Provider {
  async function complete(body: Record<string, unknown>, signal: AbortSignal | undefined, onText: (delta: string) => void) {
    const response = await call(connection, "/chat/completions", { model: connection.model, stream: true, ...body }, signal);
    const calls: { index: number; wire: WireCall }[] = [];
    const reasoning: ReasoningDetail[] = [];
    let text = "";
    let refusal = "";
    let finish: string | null = null;
    for await (const chunk of events<Chunk>(response)) {
      if (chunk.error) throw new AiError(explain(connection, Number(chunk.error.code) || 500, chunk.error.message ?? ""));
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.delta?.content) {
        text += choice.delta.content;
        onText(choice.delta.content);
      }
      refusal += choice.delta?.refusal ?? "";
      for (const piece of choice.delta?.reasoning_details ?? []) addReasoning(reasoning, piece);
      for (const delta of choice.delta?.tool_calls ?? []) addCall(calls, delta);
      finish = choice.finish_reason ?? finish;
    }
    if (refusal || finish === "content_filter") throw new RefusalError();
    if (!finish) throw new AiError(`The connection to ${connection.label} was lost before it finished. Try again.`);
    return { text, calls: calls.map((c) => c.wire), reasoning, stop: finish === "length" ? ("length" as const) : ("done" as const) };
  }

  return {
    model: connection.model,

    async step({ system, tools, turns, origin, signal, onText }: StepRequest): Promise<StepResult> {
      const result = await complete(
        {
          messages: toMessages(system, turns, origin),
          tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: plainSchema(t.parameters) } })),
        },
        signal,
        onText,
      );
      const calls = result.calls.map((c): ToolCall => ({ id: c.id, name: c.function.name, ...parseArguments(c.function.arguments) }));
      const raw = {
        role: "assistant",
        content: result.text || (calls.length ? null : "(no answer)"),
        ...(result.calls.length ? { tool_calls: result.calls } : {}),
        ...(result.reasoning.length ? { reasoning_details: result.reasoning } : {}),
      };
      // Broken arguments would be refused on the way back, so that message is rebuilt instead.
      return { text: result.text, calls, stop: result.stop, raw: calls.some((c) => c.invalid) ? null : raw };
    },

    async json({ system, prompt, schema, signal }: JsonRequest): Promise<string> {
      const plain = plainSchema(schema);
      // The schema is in the prompt too: not every server enforces response_format.
      const messages = [
        { role: "system", content: `${system}\n\n${jsonInstructions(plain)}` },
        { role: "user", content: prompt },
      ];
      const format = { type: "json_schema", json_schema: { name: "result", strict: true, schema: plain } };
      const result = await complete({ messages, response_format: format }, signal, () => {}).catch((error: unknown) => {
        if (error instanceof AiHttpError && [400, 404, 422].includes(error.status)) return complete({ messages }, signal, () => {});
        throw error;
      });
      if (result.stop === "length") throw new AiError(CUT_OFF);
      return result.text;
    },

    models: listModels,
  };
}

interface ModelList {
  data?: { id: string; name?: string; supported_parameters?: string[] }[];
}

export async function geminiModels(connection: Connection, signal: AbortSignal): Promise<ModelOption[]> {
  const { data = [] } = await getJson<ModelList>(connection, "/models", signal);
  return data.map((m) => ({ id: m.id.replace(/^models\//, "") })).filter((m) => m.id.startsWith("gemini") && !/embedding|image|tts|audio|live/.test(m.id));
}

export async function openRouterModels(connection: Connection, signal: AbortSignal): Promise<ModelOption[]> {
  // The model list is public, so only this proves the key works.
  await getJson(connection, "/key", signal);
  const { data = [] } = await getJson<ModelList>(connection, "/models", signal);
  return data.filter((m) => m.supported_parameters?.includes("tools")).map((m) => ({ id: m.id, label: m.name }));
}

export async function plainModels(connection: Connection, signal: AbortSignal): Promise<ModelOption[]> {
  const { data = [] } = await getJson<ModelList>(connection, "/models", signal);
  return data.map((m) => ({ id: m.id }));
}
