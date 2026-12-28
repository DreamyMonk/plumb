import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlockParam, BetaMessage, BetaMessageParam, BetaToolUnion } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { BetaModelInfo } from "@anthropic-ai/sdk/resources/beta/models";
import { PROVIDER_INFO } from "@shared/ai-providers";
import { AiError, CUT_OFF, RefusalError, type JsonRequest, type Provider, type StepRequest, type StepResult, type ToolSpec, type Turn } from "./types";

// "default" retries a safety-classifier decline on the model Anthropic recommends for that
// category. Benign data can occasionally trip a classifier, and a retry beats a dead end
// in the middle of an analysis.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
// The default model puts longer between-tool notes in thinking blocks; this surfaces them.
const THINKING_UPDATES_BETA = "thinking-display-updates-2026-08-18";
const MAX_JSON_RETRIES = 2;

/** What a model accepts. The default model's answers are known, which saves a request. */
interface Abilities {
  maxTokens: number;
  effort: boolean;
  adaptiveThinking: boolean;
  tuned: boolean;
}

const TUNED: Abilities = { maxTokens: 64000, effort: true, adaptiveThinking: true, tuned: true };

const readAbilities = (info: BetaModelInfo): Abilities => ({
  maxTokens: Math.min(info.max_tokens ?? 8192, 64000),
  effort: info.capabilities?.effort.supported ?? false,
  adaptiveThinking: info.capabilities?.thinking.types.adaptive.supported ?? false,
  tuned: false,
});

const safeId = (id: string) => id.replace(/[^\w-]/g, "_");

function toMessages(turns: Turn[], origin: string): BetaMessageParam[] {
  return turns.map((turn): BetaMessageParam => {
    if (turn.role === "user") return { role: "user", content: turn.texts.map((text) => ({ type: "text", text })) };
    if (turn.role === "tool") {
      return { role: "user", content: turn.results.map((r) => ({ type: "tool_result", tool_use_id: safeId(r.id), content: r.content, ...(r.isError ? { is_error: true } : {}) })) };
    }
    if (turn.raw && turn.origin === origin) return { role: "assistant", content: turn.raw as BetaContentBlockParam[] };
    const content: BetaContentBlockParam[] = [
      ...(turn.text.trim() || turn.calls.length === 0 ? [{ type: "text" as const, text: turn.text.trim() || "(no answer)" }] : []),
      ...turn.calls.map((call) => ({ type: "tool_use" as const, id: safeId(call.id), name: call.name, input: call.input })),
    ];
    return { role: "assistant", content };
  });
}

const toTools = (tools: ToolSpec[]) =>
  tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, eager_input_streaming: true })) as BetaToolUnion[];

function assertUsable(message: BetaMessage): void {
  if (message.stop_reason === "refusal") throw new RefusalError(message.stop_details?.category);
}

const textOf = (message: BetaMessage) => message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

export function anthropicProvider(key: string | null, model: string): Provider {
  // Without a key the SDK reads ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN itself.
  const client = () => (key ? new Anthropic({ apiKey: key }) : new Anthropic());
  let known: Promise<Abilities> | null = model === PROVIDER_INFO.anthropic.defaultModel ? Promise.resolve(TUNED) : null;
  const abilities = () => {
    known ??= client()
      .beta.models.retrieve(model)
      .then(readAbilities)
      .catch((error: unknown) => {
        known = null;
        throw error;
      });
    return known;
  };

  return {
    model,

    async step({ system, tools, turns, origin, signal, onText, onProgress }: StepRequest): Promise<StepResult> {
      const can = await abilities();
      const request = {
        model,
        max_tokens: can.maxTokens,
        system,
        tools: toTools(tools),
        messages: toMessages(turns, origin),
        cache_control: { type: "ephemeral" as const },
        // Multistep tool work starts at medium effort. "updates" shows short progress notes
        // between tools without exposing reasoning.
        ...(can.effort ? { output_config: { effort: "medium" as const } } : {}),
        ...(can.tuned
          ? { betas: [FALLBACK_BETA, THINKING_UPDATES_BETA], fallbacks: "default" as const, thinking: { type: "adaptive" as const, display: "updates" as const } }
          : can.adaptiveThinking
            ? { thinking: { type: "adaptive" as const } }
            : {}),
      };
      let message: BetaMessage;
      for (let retries = 0; ; ) {
        const stream = client().beta.messages.stream(request, { signal });
        try {
          for await (const event of stream) {
            if (event.type !== "content_block_delta") continue;
            if (event.delta.type === "text_delta") onText(event.delta.text);
            else if (event.delta.type === "thinking_delta" && can.tuned) onProgress(event.delta.thinking);
          }
          message = await stream.finalMessage();
          break;
        } catch (error) {
          // The only thing worth retrying here is a tool input the SDK couldn't parse at all.
          if (error instanceof Anthropic.APIError || signal.aborted || retries++ >= MAX_JSON_RETRIES) throw error;
        }
      }
      assertUsable(message);
      return {
        text: textOf(message),
        calls: message.content.flatMap((block) => (block.type === "tool_use" ? [{ id: block.id, name: block.name, input: block.input }] : [])),
        raw: message.content,
        stop: message.stop_reason === "max_tokens" ? "length" : message.stop_reason === "pause_turn" ? "continue" : "done",
      };
    },

    async json({ system, prompt, schema, effort, signal }: JsonRequest): Promise<string> {
      const can = await abilities();
      const stream = client().beta.messages.stream(
        {
          model,
          max_tokens: Math.min(can.maxTokens, 32000),
          system,
          messages: [{ role: "user", content: prompt }],
          ...(can.tuned ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
          output_config: { ...(can.effort ? { effort } : {}), format: { type: "json_schema", schema } },
        },
        { signal },
      );
      const message = await stream.finalMessage();
      assertUsable(message);
      if (message.stop_reason === "max_tokens") throw new AiError(CUT_OFF);
      return textOf(message);
    },

    async models(signal) {
      const options = [];
      for await (const info of client().beta.models.list({ limit: 100 }, { signal, maxRetries: 1 })) {
        if (info.lifecycle !== "retired") options.push({ id: info.id, label: info.display_name });
      }
      return options;
    },
  };
}
