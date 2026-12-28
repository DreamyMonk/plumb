import type { ModelOption } from "@shared/ai-providers";
import { randomUUID } from "node:crypto";
import { call, events, explain, getJson } from "./http";
import { AiError, CUT_OFF, parseArguments, plainSchema, RefusalError, type Connection, type JsonRequest, type Provider, type StepRequest, type StepResult, type ToolCall, type Turn } from "./types";

// OpenAI's Responses API. Its newest models can use tools only here, not through the
// older chat completions API.

interface OutputItem {
  type: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: { type: string; text?: string; refusal?: string }[];
}

interface StreamEvent {
  type: string;
  delta?: string;
  item?: OutputItem;
  message?: string;
  response?: { output?: OutputItem[]; error?: { message?: string } | null; incomplete_details?: { reason?: string } | null };
}

function toInput(turns: Turn[], origin: string): unknown[] {
  return turns.flatMap((turn): unknown[] => {
    if (turn.role === "user") return [{ role: "user", content: turn.texts.join("\n\n") }];
    if (turn.role === "tool") return turn.results.map((r) => ({ type: "function_call_output", call_id: r.id, output: r.isError ? `Error: ${r.content}` : r.content }));
    // Reasoning items must come back with the tool calls they led to.
    if (turn.raw && turn.origin === origin) return turn.raw as unknown[];
    return [
      ...(turn.text ? [{ role: "assistant", content: turn.text }] : []),
      ...turn.calls.map((c) => ({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) })),
    ];
  });
}

/** The list has every model OpenAI sells, most of which can't hold a conversation. */
const isChatModel = (id: string) => /^(gpt-|o\d|chatgpt)/.test(id) && !/audio|image|realtime|tts|transcribe|search|instruct|embedding|moderation/.test(id);

export function openAiProvider(connection: Connection): Provider {
  async function respond(body: Record<string, unknown>, signal: AbortSignal | undefined, onText: (delta: string) => void) {
    // store: false keeps the conversation off OpenAI's servers once it has answered.
    const response = await call(connection, "/responses", { model: connection.model, stream: true, store: false, ...body }, signal);
    const items: OutputItem[] = [];
    let output: OutputItem[] | null = null;
    let stop: StepResult["stop"] = "done";
    for await (const event of events<StreamEvent>(response)) {
      if (event.type === "response.output_text.delta" && event.delta) onText(event.delta);
      else if (event.type === "response.output_item.done" && event.item) items.push(event.item);
      else if (event.type === "response.completed" || event.type === "response.incomplete") {
        output = event.response?.output?.length ? event.response.output : items;
        if (event.type === "response.incomplete") {
          if (event.response?.incomplete_details?.reason === "content_filter") throw new RefusalError();
          stop = "length";
        }
      } else if (event.type === "response.failed" || event.type === "error") {
        throw new AiError(explain(connection, 500, event.response?.error?.message ?? event.message ?? ""));
      }
    }
    if (!output) throw new AiError(`The connection to ${connection.label} was lost before it finished. Try again.`);
    const parts = output.flatMap((item) => (item.type === "message" ? (item.content ?? []) : []));
    if (parts.some((part) => part.type === "refusal")) throw new RefusalError();
    return { output, stop, text: parts.map((part) => part.text ?? "").join("") };
  }

  return {
    model: connection.model,

    async step({ system, tools, turns, origin, signal, onText }: StepRequest): Promise<StepResult> {
      const { output, stop, text } = await respond(
        {
          instructions: system,
          input: toInput(turns, origin),
          tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: plainSchema(t.parameters), strict: false })),
        },
        signal,
        onText,
      );
      const calls = output.flatMap((item): ToolCall[] => (item.type === "function_call" ? [{ id: item.call_id ?? randomUUID(), name: item.name ?? "", ...parseArguments(item.arguments ?? "") }] : []));
      // Broken arguments would be refused on the way back, so that message is rebuilt instead.
      return { text, calls, stop, raw: calls.some((c) => c.invalid) ? null : output };
    },

    async json({ system, prompt, schema, signal }: JsonRequest): Promise<string> {
      const { text, stop } = await respond(
        { instructions: system, input: [{ role: "user", content: prompt }], text: { format: { type: "json_schema", name: "result", schema: plainSchema(schema), strict: true } } },
        signal,
        () => {},
      );
      if (stop === "length") throw new AiError(CUT_OFF);
      return text;
    },

    async models(signal): Promise<ModelOption[]> {
      const { data } = await getJson<{ data: { id: string; created?: number }[] }>(connection, "/models", signal);
      return data.filter((m) => isChatModel(m.id)).sort((a, b) => (b.created ?? 0) - (a.created ?? 0)).map(({ id }) => ({ id }));
    },
  };
}
