import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { addressProblem, PROVIDER_INFO, type AiProvider } from "@shared/ai-providers";
import type { ChatEvent } from "@shared/types";
import { applySettings } from "@engine/config";
import { runChatTurn } from "@engine/ai/chat";
import { aiErrorMessage, checkAi, extractJson, structured } from "@engine/ai/client";
import { upgradeChat } from "@engine/ai/transcript";
import { importFiles } from "@engine/ingest/import";
import { closeDb } from "@engine/storage/db";
import type { StoredChat } from "@engine/storage/store";

// A stand-in for each kind of AI service. It answers with the shapes the real ones
// document, and records every request.

interface Seen {
  path: string;
  auth: string | undefined;
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}
type Answer = { status?: number; json?: unknown; sse?: unknown[]; ndjson?: unknown[]; cut?: boolean };

let answers: Answer[] = [];
let routes: Record<string, Answer> = {};
let seen: Seen[] = [];
const server = http.createServer((request, response) => {
  let text = "";
  request.on("data", (chunk) => (text += chunk));
  request.on("end", () => {
    const url = request.url ?? "";
    seen.push({ path: url, auth: request.headers.authorization, body: text ? JSON.parse(text) : {} });
    const answer = routes[url] ?? answers.shift() ?? { status: 500, json: { error: { message: "no answer left" } } };
    if (answer.sse) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(": keep-alive comment\n\n");
      for (const event of answer.sse) {
        const { type } = event as { type?: string };
        response.write(`${type ? `event: ${type}\n` : ""}data: ${JSON.stringify(event)}\n\n`);
      }
      return void response.end(answer.cut ? undefined : "data: [DONE]\n\n");
    }
    if (answer.ndjson) return void response.end(answer.ndjson.map((line) => JSON.stringify(line)).join("\n"));
    response.writeHead(answer.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify(answer.json));
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plumb-providers-"));
fs.writeFileSync(path.join(dir, "people.csv"), "email,city,spend\nana.lopez@example.com,Lima,10\nbo.chen@example.com,Oslo,20\ncy.roy@example.com,Lima,30\n");
await importFiles([path.join(dir, "people.csv")], () => {});

const use = (provider: AiProvider, model = "test-model", key: string | null = "sk-secret-key") =>
  applySettings({ ai: { provider, model, address: base, key }, kafkaUsername: null, kafkaPassword: null, ingestPort: 4780, ingestLan: false });
const newChat = (): StoredChat => ({ id: "c", title: "", createdAt: "", updatedAt: "", turns: [], ui: [] });
async function ask(chat: StoredChat, text: string) {
  const events: ChatEvent[] = [];
  await runChatTurn(chat, text, (event) => events.push(event), new AbortController().signal);
  return { events, answer: events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("") };
}
const failure = (work: Promise<unknown>) => work.then(() => "no error", aiErrorMessage);

const SQL = "SELECT email, spend FROM people ORDER BY spend DESC LIMIT 1";
const ARGS = JSON.stringify({ sql: SQL, purpose: "Top spender", show_user: false });

beforeEach(() => {
  answers = [];
  routes = {};
  seen = [];
});
afterEach(() => expect(answers).toEqual([]));
afterAll(async () => {
  server.close();
  server.closeAllConnections();
  await closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

const DETAILS = { capabilities: ["completion", "tools"], model_info: { "llama.context_length": 131072 } };

/** One tool call, then an answer, in each service's own format. `check` reads the second request. */
const services: { provider: AiProvider; path: string; first: Answer; last: Answer; check: (body: Seen["body"]) => void }[] = [
  {
    provider: "openai",
    path: "/responses",
    first: {
      sse: [
        { type: "response.output_item.done", item: { type: "reasoning", id: "rs_1", encrypted_content: "sealed" } },
        { type: "response.completed", response: { status: "completed", output: [{ type: "reasoning", id: "rs_1", encrypted_content: "sealed" }, { type: "function_call", id: "fc_1", call_id: "call_1", name: "run_sql", arguments: ARGS }] } },
      ],
    },
    last: {
      sse: [
        { type: "response.output_text.delta", delta: "Lima " },
        { type: "response.output_text.delta", delta: "leads." },
        { type: "response.completed", response: { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Lima leads." }] }] } },
      ],
    },
    check: (body) => {
      expect(body.store).toBe(false);
      expect(body.input.map((i: { type?: string }) => i.type)).toEqual([undefined, "reasoning", "function_call", "function_call_output"]);
      expect(body.input[1].encrypted_content).toBe("sealed");
      expect(body.input[3].call_id).toBe("call_1");
    },
  },
  {
    provider: "gemini",
    path: "/chat/completions",
    first: {
      sse: [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "g1", type: "function", function: { name: "run_sql", arguments: ARGS }, extra_content: { google: { thought_signature: "signed" } } }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ],
    },
    last: { sse: [{ choices: [{ delta: { content: "Lima leads." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }] },
    check: (body) => {
      expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
      expect(body.messages[2].tool_calls[0].extra_content.google.thought_signature).toBe("signed");
      expect(body.messages[3].tool_call_id).toBe("g1");
    },
  },
  {
    provider: "openrouter",
    path: "/chat/completions",
    first: {
      sse: [
        { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", index: 0, text: "Let me " }] } }] },
        { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", index: 0, text: "look", signature: "sig" }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "o1", type: "function", function: { name: "run_sql", arguments: "" } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ARGS.slice(0, 20) } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ARGS.slice(20) } }] } }] },
        { choices: [{ delta: { content: "" }, finish_reason: "tool_calls" }] },
      ],
    },
    last: { sse: [{ choices: [{ delta: { content: "Lima leads." }, finish_reason: "stop" }] }] },
    check: (body) => expect(body.messages[2].reasoning_details).toEqual([{ type: "reasoning.text", index: 0, text: "Let me look", signature: "sig" }]),
  },
  {
    provider: "ollama",
    path: "/api/chat",
    first: { ndjson: [{ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "run_sql", arguments: JSON.parse(ARGS) } }] }, done: false }, { message: { content: "" }, done: true, done_reason: "stop" }] },
    last: { ndjson: [{ message: { content: "Lima " }, done: false }, { message: { content: "leads." }, done: false }, { message: { content: "" }, done: true, done_reason: "stop" }] },
    check: (body) => {
      expect(body.options.num_ctx).toBeGreaterThanOrEqual(16384);
      expect(body.messages.at(-1)).toMatchObject({ role: "tool", tool_name: "run_sql" });
    },
  },
];

describe.each(services)("chatting through $provider", ({ provider, path: route, first, last, check }) => {
  it("uses tools, streams the answer and never sends personal data", async () => {
    use(provider);
    routes = { "/api/show": { json: DETAILS } };
    answers = [first, last];
    const chat = newChat();
    const { events, answer } = await ask(chat, "Who is bo.chen@example.com?");
    expect(answer).toBe("Lima leads.");
    expect(events.find((e) => e.type === "tool_end")).toMatchObject({ status: "done", sql: SQL });
    const calls = seen.filter((s) => s.path === route);
    expect(calls).toHaveLength(2);
    expect(calls[0].auth).toBe("Bearer sk-secret-key");
    expect(calls[0].body.tools).toHaveLength(10);
    expect(JSON.stringify(calls[0].body.tools)).not.toContain(String(Number.MAX_SAFE_INTEGER));
    check(calls[1].body);
    const sent = JSON.stringify(calls.map((c) => c.body));
    expect(sent).not.toMatch(/@example\.com/);
    expect(sent).toMatch(/email_[0-9a-f]{6}/);
  });

  it("carries on a chat that another model started", async () => {
    use("custom", "first-model");
    answers = [
      { sse: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "x|1", function: { name: "run_sql", arguments: ARGS } }] }, finish_reason: "tool_calls" }] }] },
      { sse: [{ choices: [{ delta: { content: "Hello.", reasoning_details: [{ type: "reasoning.encrypted", data: "private" }] }, finish_reason: "stop" }] }] },
    ];
    const chat = newChat();
    await ask(chat, "Hi");
    use(provider);
    routes = { "/api/show": { json: DETAILS } };
    answers = [last];
    seen = [];
    expect((await ask(chat, "Go on")).answer).toBe("Lima leads.");
    const sent = JSON.stringify(seen.find((s) => s.path === route)!.body);
    expect(sent).toContain("Hello.");
    expect(sent).toContain("Top spender");
    expect(sent).not.toContain("private");
  });

  it("explains a wrong key without repeating it", async () => {
    use(provider, "another-model");
    routes = { "/api/show": { status: 401, json: { error: "bad key sk-secret-key" } } };
    answers = provider === "ollama" ? [] : [{ status: 401, json: { error: { message: "Incorrect API key provided: sk-secret-key" } } }];
    const message = await failure(ask(newChat(), "Hi"));
    expect(message).toContain("rejected the API key");
    expect(message).not.toContain("sk-secret");
  });
});

describe("chatting through anthropic", () => {
  const start = { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } };
  const block = (index: number, content_block: unknown, delta: unknown) => [{ type: "content_block_start", index, content_block }, { type: "content_block_delta", index, delta }, { type: "content_block_stop", index }];
  const end = (stop_reason: string) => [{ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" }];
  const says = (text: string): Answer => ({ sse: [start, ...block(0, { type: "text", text: "" }, { type: "text_delta", text }), ...end("end_turn")] });
  const MESSAGES = "/v1/messages";
  beforeEach(() => void (process.env.ANTHROPIC_BASE_URL = base));
  afterAll(() => void delete process.env.ANTHROPIC_BASE_URL);

  it("replays signed reasoning unchanged on the default model", async () => {
    use("anthropic", PROVIDER_INFO.anthropic.defaultModel!);
    answers = [
      { sse: [start, ...block(0, { type: "thinking", thinking: "", signature: "" }, { type: "signature_delta", signature: "sealed" }), ...block(1, { type: "tool_use", id: "toolu_1", name: "run_sql", input: {} }, { type: "input_json_delta", partial_json: ARGS }), ...end("tool_use")] },
      says("Lima leads."),
    ];
    expect((await ask(newChat(), "Hi")).answer).toBe("Lima leads.");
    expect(seen.map((s) => s.path)).toEqual([MESSAGES, MESSAGES]);
    expect(seen[1].body.messages[1].content[0]).toMatchObject({ type: "thinking", signature: "sealed" });
    expect(seen[1].body.messages[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1" });
    expect(seen[0].body).toMatchObject({ fallbacks: "default", thinking: { type: "adaptive", display: "updates" } });
  });

  it("asks other models only for what they support, and can carry on another service's chat", async () => {
    use("custom");
    answers = [
      { sse: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "x|1", function: { name: "run_sql", arguments: ARGS } }] }, finish_reason: "tool_calls" }] }] },
      { sse: [{ choices: [{ delta: { content: "Hello." }, finish_reason: "stop" }] }] },
    ];
    const chat = newChat();
    await ask(chat, "Hi");
    use("anthropic", "small-model");
    const no = { supported: false };
    routes = { "/v1/models/small-model": { json: { id: "small-model", max_tokens: 8000, capabilities: { effort: no, thinking: { supported: false, types: { adaptive: no, enabled: no } } } } } };
    answers = [says("Go.")];
    seen = [];
    expect((await ask(chat, "Go on")).answer).toBe("Go.");
    const { body } = seen.find((s) => s.path === MESSAGES)!;
    expect(body.max_tokens).toBe(8000);
    for (const field of ["thinking", "output_config", "fallbacks"]) expect(body).not.toHaveProperty(field);
    expect(body.messages[1].content[0]).toMatchObject({ type: "tool_use", id: "x_1" });
    expect(body.messages[2].content[0].tool_use_id).toBe("x_1");
  });
});

describe("when a service misbehaves", () => {
  it("separates parallel calls that share an index, and lets the AI correct broken arguments", async () => {
    use("custom");
    answers = [
      { sse: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "a", function: { name: "run_sql", arguments: ARGS } }, { index: 0, id: "b", function: { name: "run_sql", arguments: '{"sql": ' } }] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }] },
      { sse: [{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }] },
    ];
    const { events } = await ask(newChat(), "Hi");
    expect(events.filter((e) => e.type === "tool_end").map((e) => (e as { status: string }).status).sort()).toEqual(["done", "error"]);
    const [, , assistant, one, two] = seen[1].body.messages;
    expect(assistant.tool_calls.map((c: { function: { arguments: string } }) => JSON.parse(c.function.arguments))).toEqual([JSON.parse(ARGS), {}]);
    expect([one.tool_call_id, two.tool_call_id]).toEqual(["a", "b"]);
    expect(two.content).toContain("valid JSON");
  });

  it("reports an error that arrives mid-answer, and leaves the chat as it was", async () => {
    use("openrouter");
    answers = [{ sse: [{ choices: [{ delta: { content: "Half an" } }] }, { error: { code: 502, message: "Provider disconnected" }, choices: [{ delta: { content: "" }, finish_reason: "error" }] }] }];
    const chat = newChat();
    expect(await failure(ask(chat, "Hi"))).toContain("Provider disconnected");
    expect(chat.turns).toEqual([]);
  });

  it("notices a connection that drops", async () => {
    use("custom");
    answers = [{ sse: [{ choices: [{ delta: { content: "Half an" } }] }], cut: true }];
    expect(await failure(ask(newChat(), "Hi"))).toContain("was lost");
  });

  it("tries again when the service is busy", async () => {
    use("custom");
    answers = [{ status: 503, json: { error: { message: "busy" } } }, { sse: [{ choices: [{ delta: { content: "Hello" }, finish_reason: "stop" }] }] }];
    expect((await ask(newChat(), "Hi")).answer).toBe("Hello");
  });

  it("says when credit has run out", async () => {
    use("openai");
    answers = [{ status: 429, json: { error: { message: "You exceeded your current quota", code: "insufficient_quota" } } }];
    expect(await failure(ask(newChat(), "Hi"))).toContain("no credit or quota");
  });

  it("says when nothing is listening", async () => {
    applySettings({ ai: { provider: "ollama", model: "m", address: "http://127.0.0.1:9", key: null }, kafkaUsername: null, kafkaPassword: null, ingestPort: 4780, ingestLan: false });
    expect(await failure(ask(newChat(), "Hi"))).toContain("Is it running?");
  });

  it("refuses local models that can't do the job, before running them", async () => {
    use("ollama");
    routes = { "/api/show": { json: { capabilities: ["completion"] } } };
    expect(await failure(ask(newChat(), "Hi"))).toContain("can't use tools");
    use("ollama", "tiny");
    routes = { "/api/show": { json: { capabilities: ["tools"], model_info: { "x.context_length": 2048 } } } };
    expect(await failure(ask(newChat(), "Hi"))).toContain("2,048 tokens");
    expect(seen.some((s) => s.path === "/api/chat")).toBe(false);
  });
});

describe("answers as JSON", () => {
  const schema = z.object({ title: z.string(), size: z.number().int() });
  const request = { system: "s", prompt: "p", schema, effort: "low" as const };
  const say = (content: string): Answer => ({ sse: [{ choices: [{ delta: { content }, finish_reason: "stop" }] }] });

  it("finds JSON inside Markdown, thinking and small talk", () => {
    expect(extractJson('<think>{"a":0}</think>Sure!\n```json\n{"a":1}\n```\nDone.')).toEqual({ a: 1 });
  });

  it("works on servers without JSON mode, and gives a wrong answer one more chance", async () => {
    use("custom");
    answers = [{ status: 400, json: { error: { message: "response_format is not supported" } } }, say('{"title":"x"}'), say('{"title":"x","size":2}')];
    expect(await structured(request)).toEqual({ title: "x", size: 2 });
    expect(seen[0].body.response_format.type).toBe("json_schema");
    expect(seen[1].body.response_format).toBeUndefined();
    expect(seen[2].body.messages[1].content).toContain("size");
  });

  it("gives up politely after two wrong answers", async () => {
    use("custom");
    answers = [say("no idea"), say("still no idea")];
    expect(await failure(structured(request))).toContain("larger model");
  });
});

describe("testing the connection", () => {
  it("never runs a model", async () => {
    use("openrouter", "vendor/good");
    routes = {
      "/key": { json: { data: {} } },
      "/models": { json: { data: [{ id: "vendor/good", name: "Good", supported_parameters: ["tools"] }, { id: "vendor/no-tools", supported_parameters: [] }] } },
    };
    expect(await checkAi()).toEqual({ ok: true, message: "Connected. vendor/good is ready.", models: [{ id: "vendor/good", label: "Good" }] });
    use("openrouter", "vendor/no-tools");
    expect(await checkAi()).toMatchObject({ ok: false, message: expect.stringContaining("Choose another") });
    use("openrouter", "");
    expect(await checkAi()).toMatchObject({ ok: false, message: "Connected. Now choose a model." });
    expect(seen.every((s) => ["/key", "/models"].includes(s.path))).toBe(true);
  });

  it("recognizes Ollama's short names and an empty Ollama", async () => {
    use("ollama", "llama3.2", null);
    routes = { "/api/tags": { json: { models: [{ name: "llama3.2:latest" }] } }, "/api/show": { json: DETAILS } };
    expect((await checkAi()).ok).toBe(true);
    expect(seen[0].auth).toBeUndefined();
    routes = { "/api/tags": { json: { models: [] } } };
    expect((await checkAi()).message).toContain("ollama pull");
  });
});

describe("addresses", () => {
  it("allows plain http only on the user's own network", () => {
    for (const ok of ["http://127.0.0.1:11434", "http://localhost:1234/v1", "http://192.168.1.20:8000/v1", "http://[::1]:8080", "https://api.example.com/v1"]) expect(addressProblem(ok)).toBeNull();
    for (const bad of ["http://api.example.com/v1", "http://127.0.0.1.example.com", "ftp://127.0.0.1", "https://user:key@example.com", "https://example.com/v1?key=1", "nonsense"]) expect(addressProblem(bad), bad).toBeTruthy();
  });
});

describe("chats from older versions", () => {
  it("keeps what was said and drops private reasoning", () => {
    const chat = upgradeChat({
      ...newChat(),
      turns: undefined,
      api: [
        { role: "user", content: [{ type: "text", text: "tables" }, { type: "text", text: "Hi" }] },
        { role: "assistant", content: [{ type: "thinking", text: "hmm" }, { type: "text", text: "Looking." }, { type: "tool_use", id: "t1", name: "run_sql", input: { sql: "x" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "1 row" }] },
        { role: "assistant", content: "Done." },
      ],
    });
    expect(chat.turns).toEqual([
      { role: "user", texts: ["tables", "Hi"] },
      { role: "assistant", text: "Looking.", calls: [{ id: "t1", name: "run_sql", input: { sql: "x" } }], raw: null, origin: "" },
      { role: "tool", results: [{ id: "t1", name: "run_sql", content: "1 row", isError: false }] },
      { role: "assistant", text: "Done.", calls: [], raw: null, origin: "" },
    ]);
    expect(chat).not.toHaveProperty("api");
  });
});
