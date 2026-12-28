import { randomUUID } from "node:crypto";
import { call, errorText, getJson, lines } from "./http";
import { AiError, CUT_OFF, jsonInstructions, NO_TOOLS, plainSchema, type Connection, type JsonRequest, type Provider, type StepRequest, type StepResult, type Turn } from "./types";

// Ollama's own API rather than its OpenAI-compatible one, for one reason: only here can a
// request set the context size. The default on most computers is 4,096 tokens, and Ollama
// silently cuts off anything longer, which would lose Plumb's instructions.

const CONTEXT_SIZES = [16384, 32768, 65536, 131072, 262144];
const ROOM_FOR_ANSWER = 4096;
/** Cautious: text with many numbers and column names has about this many characters a token. */
const CHARS_PER_TOKEN = 3;

interface Message {
  role: string;
  content: string;
  thinking?: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
}

interface Chunk {
  message?: Partial<Message>;
  done?: boolean;
  done_reason?: string;
  error?: string;
}

interface ModelDetails {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
}

function toMessages(system: string, turns: Turn[], origin: string): Message[] {
  return [
    { role: "system", content: system },
    ...turns.flatMap((turn): Message[] => {
      if (turn.role === "user") return [{ role: "user", content: turn.texts.join("\n\n") }];
      if (turn.role === "tool") return turn.results.map((r) => ({ role: "tool", tool_name: r.name, content: r.isError ? `Error: ${r.content}` : r.content }));
      if (turn.raw && turn.origin === origin) return [turn.raw as Message];
      return [{ role: "assistant", content: turn.text, ...(turn.calls.length ? { tool_calls: turn.calls.map((c) => ({ function: { name: c.name, arguments: c.input as Record<string, unknown> } })) } : {}) }];
    }),
  ];
}

export function ollamaProvider(connection: Connection): Provider {
  let details: Promise<ModelDetails> | null = null;
  const describe = (signal?: AbortSignal) => {
    details ??= getJson<ModelDetails>(connection, "/api/show", signal ?? AbortSignal.timeout(30_000), { model: connection.model }).catch((error: unknown) => {
      details = null;
      throw error;
    });
    return details;
  };

  /** The smallest size that fits, because a bigger one takes more memory. */
  async function contextSize(body: unknown, signal?: AbortSignal): Promise<number> {
    const { model_info = {} } = await describe(signal);
    const limit = Number(Object.entries(model_info).find(([name]) => name.endsWith(".context_length"))?.[1]) || Infinity;
    const needed = Math.ceil(JSON.stringify(body).length / CHARS_PER_TOKEN) + ROOM_FOR_ANSWER;
    if (needed > limit) {
      throw new AiError(`This is too much for ${connection.model}, which can read about ${limit.toLocaleString("en-US")} tokens. Start a new chat, use fewer tables, or choose another model in Settings.`);
    }
    return Math.min(CONTEXT_SIZES.find((size) => size >= needed) ?? needed, limit);
  }

  async function chat(body: { messages: Message[]; tools?: unknown[]; format?: unknown }, signal: AbortSignal | undefined, onText: (delta: string) => void) {
    const num_ctx = await contextSize(body, signal);
    const response = await call(connection, "/api/chat", { model: connection.model, stream: true, options: { num_ctx }, ...body }, signal);
    const message: Message & { tool_calls: NonNullable<Message["tool_calls"]> } = { role: "assistant", content: "", tool_calls: [] };
    let finish: string | null = null;
    for await (const line of lines(response)) {
      const chunk = JSON.parse(line) as Chunk;
      if (chunk.error) throw new AiError(`${connection.label} stopped: ${errorText(line)}`);
      if (chunk.message?.content) {
        message.content += chunk.message.content;
        onText(chunk.message.content);
      }
      if (chunk.message?.thinking) message.thinking = (message.thinking ?? "") + chunk.message.thinking;
      message.tool_calls.push(...(chunk.message?.tool_calls ?? []));
      if (chunk.done) finish = chunk.done_reason ?? "stop";
    }
    if (!finish) throw new AiError(`The connection to ${connection.label} was lost before it finished. Try again.`);
    return { message, stop: finish === "length" ? ("length" as const) : ("done" as const) };
  }

  return {
    model: connection.model,

    async step({ system, tools, turns, origin, signal, onText }: StepRequest): Promise<StepResult> {
      const { capabilities } = await describe(signal);
      if (capabilities && !capabilities.includes("tools")) throw new AiError(NO_TOOLS(connection.model));
      const { message, stop } = await chat(
        { messages: toMessages(system, turns, origin), tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: plainSchema(t.parameters) } })) },
        signal,
        onText,
      );
      const { tool_calls, ...rest } = message;
      return {
        text: message.content,
        calls: tool_calls.map((c) => ({ id: `call_${randomUUID()}`, name: c.function.name, input: c.function.arguments ?? {} })),
        raw: tool_calls.length ? message : rest,
        stop,
      };
    },

    async json({ system, prompt, schema, signal }: JsonRequest): Promise<string> {
      const plain = plainSchema(schema);
      const messages = [
        { role: "system", content: `${system}\n\n${jsonInstructions(plain)}` },
        { role: "user", content: prompt },
      ];
      const { message, stop } = await chat({ messages, format: plain }, signal, () => {});
      if (stop === "length") throw new AiError(CUT_OFF);
      return message.content;
    },

    async models(signal) {
      const { models = [] } = await getJson<{ models?: { name: string }[] }>(connection, "/api/tags", signal);
      return models.map((m) => ({ id: m.name }));
    },

    async modelProblem(signal) {
      const { capabilities } = await describe(signal);
      return capabilities && !capabilities.includes("tools") ? NO_TOOLS(connection.model) : null;
    },
  };
}
