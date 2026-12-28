import type { StoredChat } from "../storage/store";
import type { ToolCall, Turn } from "./providers/types";

// Chats saved before Plumb could use more than one AI service hold that service's own
// messages. They are read into the shared form once, the next time they are used.

interface OldBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface OldMessage {
  role: "user" | "assistant";
  content: string | OldBlock[];
}

export function upgradeTranscript(messages: OldMessage[]): Turn[] {
  const names = new Map<string, string>();
  return messages.flatMap(({ role, content }): Turn[] => {
    const blocks: OldBlock[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
    const texts = blocks.flatMap((b) => (b.type === "text" && b.text ? [b.text] : []));
    if (role === "assistant") {
      const calls = blocks.flatMap((b): ToolCall[] => (b.type === "tool_use" && b.id && b.name ? [{ id: b.id, name: b.name, input: b.input ?? {} }] : []));
      for (const call of calls) names.set(call.id, call.name);
      // Private reasoning is left behind: it only fits the exact version that wrote it.
      return [{ role, text: texts.join(""), calls, raw: null, origin: "" }];
    }
    const results = blocks.flatMap((b) =>
      b.type === "tool_result" && b.tool_use_id
        ? [{ id: b.tool_use_id, name: names.get(b.tool_use_id) ?? "", content: typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? ""), isError: Boolean(b.is_error) }]
        : [],
    );
    return [...(results.length ? [{ role: "tool" as const, results }] : []), ...(texts.length ? [{ role: "user" as const, texts }] : [])];
  });
}

export function upgradeChat(saved: Omit<StoredChat, "turns"> & { turns?: Turn[]; api?: OldMessage[]; transcriptVersion?: string }): StoredChat {
  const { api, transcriptVersion: _old, turns, ...chat } = saved;
  return { ...chat, turns: turns ?? upgradeTranscript(api ?? []) };
}
