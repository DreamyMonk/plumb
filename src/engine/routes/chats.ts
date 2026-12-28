import { applyChatEvent } from "@shared/chat-parts";
import type { ChatEvent, UiMessage, UiPart } from "@shared/types";
import { z } from "zod";
import { runChatTurn } from "../ai/chat";
import { aiErrorMessage } from "../ai/client";
import { upgradeChat } from "../ai/transcript";
import { json, ndjson, notFound } from "../http/respond";
import type { Routes } from "../http/router";
import { chats, newId } from "../storage/store";

export const chatRoutes: Routes = {
  "GET /api/chats": async () => {
    const list = await chats.list();
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return json(list.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })));
  },

  "POST /api/chats": async () => {
    const now = new Date().toISOString();
    const chat = { id: newId(), title: "New chat", createdAt: now, updatedAt: now, turns: [], ui: [] };
    await chats.save(chat);
    return json(chat);
  },

  "GET /api/chats/:id": async (_request, { id }) => {
    const chat = await chats.get(id);
    return chat ? json({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt, ui: chat.ui }) : notFound("Chat");
  },

  "DELETE /api/chats/:id": async (_request, { id }) => {
    await chats.remove(id);
    return json({ ok: true });
  },

  "POST /api/chats/:id/messages": async (request, { id }) => {
    const parsed = z.object({ text: z.string().min(1).max(20000) }).safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "Empty message." }, 400);
    const saved = await chats.get(id).catch(() => null);
    if (!saved) return notFound("Chat");
    const chat = upgradeChat(saved);
    const { text } = parsed.data;

    return ndjson<ChatEvent>(request, async (emit, signal) => {
      let parts: UiPart[] = [];
      const send = (event: ChatEvent) => {
        parts = applyChatEvent(parts, event);
        emit(event);
      };
      const user: UiMessage = { id: newId(), role: "user", parts: [{ type: "text", text }] };
      const assistant: UiMessage = { id: newId(), role: "assistant", parts: [] };
      const title = chat.ui.length === 0 ? text.slice(0, 60) : chat.title;

      try {
        await runChatTurn(chat, text, send, signal);
        emit({ type: "done", title });
      } catch (error) {
        if (signal.aborted) {
          assistant.error = "Stopped.";
        } else {
          assistant.error = aiErrorMessage(error);
          emit({ type: "error", message: assistant.error });
        }
      }
      assistant.parts = parts;
      chat.ui = [...chat.ui, user, assistant];
      chat.title = title;
      chat.updatedAt = new Date().toISOString();
      await chats.save(chat);
    });
  },
};
