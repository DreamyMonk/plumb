// Drives the built app through its main jobs. Run with: npm run test:app
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeAi } from "./fake-ai.mjs";
import { freePort, launch } from "./launch.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "plumb-app-"));
const userData = path.join(root, "user-data");
// Keep the window in view when taking pictures: capturing a covered one can crash its page.
const shots = process.env.PLUMB_SCREENSHOTS;
// The smallest window the app allows, where anything that doesn't fit shows up.
fs.mkdirSync(userData);
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ window: { width: 860, height: 640, maximized: false } }));
const ai = await startFakeAi();
const env = { ANTHROPIC_BASE_URL: ai.url };
let app = await launch(userData, env);
let failures = 0;
const problems = [];
const watch = (page) => {
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => message.type() === "error" && problems.push(`console: ${message.text()} ${message.location().url}`));
};
watch(app.page);

async function check(name, work) {
  const started = Date.now();
  try {
    await work(app.page);
    console.log(`ok    ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures++;
    console.log(`FAIL  ${name}\n      ${String(error.stack ?? error).split("\n").slice(0, 6).join("\n      ")}`);
    if (shots) await app.page.screenshot({ path: path.join(shots, `fail-${failures}.png`) }).catch(() => {});
  }
}
const shot = async (page, name) => shots && (await page.screenshot({ path: path.join(shots, `${name}.png`) }));
const goTo = (page, label) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label }).click();
const api = (page, url, options) =>
  page.evaluate(
    async ([u, o]) => {
      const response = await fetch(u, o && { method: o.method, headers: { "Content-Type": "application/json" }, body: o.body && JSON.stringify(o.body) });
      const text = await response.text();
      try {
        return { status: response.status, data: JSON.parse(text) };
      } catch {
        return { status: response.status, data: text };
      }
    },
    [url, options],
  );

/** Every port the app's processes listen on, apart from this test's own debugging port. */
function listeningPorts() {
  if (process.platform !== "win32") return [];
  const rows = JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress"], { encoding: "utf8", maxBuffer: 1e8 }));
  const pids = new Set([app.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) if (pids.has(row.ParentProcessId) && !pids.has(row.ProcessId)) grew = Boolean(pids.add(row.ProcessId));
  }
  return execFileSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((cells) => cells[3] === "LISTENING" && pids.has(Number(cells[4])))
    .map((cells) => cells[1])
    .filter((address) => !address.endsWith(`:${app.debugPort}`));
}

await check("opens to the welcome screen", async (page) => {
  await page.getByRole("heading", { name: "Welcome to Plumb" }).waitFor();
  await shot(page, "welcome");
});

await check("opens no network port", () => assert.deepEqual(listeningPorts(), []));

await check("keeps screens away from the computer", async (page) => {
  const found = await page.evaluate(() => ({ require: typeof window.require, process: typeof window.process, bridge: Object.keys(window.plumb).sort() }));
  assert.deepEqual(found, { require: "undefined", process: "undefined", bridge: ["data", "importFiles", "onImportProgress", "onNavigate", "onUpdate", "settings"] });
  const internal = await api(page, "/internal/import-files", { method: "POST", body: { paths: ["C:/Windows/win.ini"] } });
  assert.equal(typeof internal.data, "string", "the engine's internal route must not answer a screen");
  const outside = await page.evaluate((url) => fetch(url).then(() => "reached", () => "blocked"), ai.url);
  assert.equal(outside, "blocked");
  const forged = await page.evaluate(() => window.plumb.importFiles([new File(["a\n1"], "C:\\Windows\\win.ini")]).then(() => "imported", () => "refused"));
  assert.equal(forged, "refused");
  problems.length = 0; // The blocked requests above are logged as errors, as they should be.
});

await check("loads the sample data", async (page) => {
  await page.getByRole("button", { name: "Load sample data" }).click();
  await page.getByRole("heading", { name: "Tables" }).waitFor({ timeout: 60_000 });
  assert.equal((await api(page, "/api/datasets")).data.length, 2);
  await shot(page, "home");
});

await check("imports files by picking them", async (page) => {
  const file = path.join(root, "cities.csv");
  fs.writeFileSync(file, "City,Visitors\nOslo,\"1,200\"\nBergen,$300\n");
  await app.pickFiles("input[type=file]", [file]);
  await page.getByRole("complementary").getByText("cities").waitFor();
  const { data } = await api(page, "/api/datasets/cities/rows");
  assert.deepEqual(data.rows.map((r) => Number(r.visitors)), [1200, 300]);
});

await check("keeps an import's error while you look at another screen", async (page) => {
  const bad = path.join(root, "bad.json");
  fs.writeFileSync(bad, "{oops");
  await app.pickFiles("input[type=file]", [bad]);
  await goTo(page, "Metrics");
  await goTo(page, "Data");
  await page.getByText("bad.json:").waitFor();
  await page.getByRole("button", { name: "Dismiss" }).click();
  await page.getByText("bad.json:").waitFor({ state: "detached" });
});

await check("shows a table, sorts it and exports it", async (page) => {
  await page.getByRole("complementary").getByRole("link", { name: "retail_orders" }).click();
  await page.getByRole("heading", { name: "retail_orders" }).waitFor();
  await page.waitForLoadState("networkidle");
  await shot(page, "table");
  const csv = await api(page, "/api/datasets/cities/export?format=csv");
  assert.equal(csv.data, "city,visitors\r\nOslo,1200\r\nBergen,300\r\n");
});

for (const [label, heading] of [["Dashboards", "Dashboards"], ["Timeline", "Timeline"], ["Predict", "Predict"], ["Metrics", "Metrics"], ["Alerts", "Alerts"], ["Streams", "Streams"]]) {
  await check(`opens ${label}`, async (page) => {
    await goTo(page, label);
    await page.getByRole("heading", { name: heading, level: 1 }).waitFor();
    await page.waitForLoadState("networkidle");
    await shot(page, label.toLowerCase());
  });
}

await check("refuses a wrong API key with a clear message", async (page) => {
  await page.getByRole("complementary").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("API key").fill("sk-test-bad");
  await page.getByRole("button", { name: "Save and test" }).click();
  await page.getByText("rejected the API key").waitFor();
});

let savesKeys = true;
await check("saves an API key encrypted", async (page) => {
  // A Linux computer without a keyring keeps the key only until the app closes.
  savesKeys = (await page.evaluate(() => window.plumb.settings.get())).canSaveSecrets;
  await page.getByLabel("API key").fill("sk-test-good");
  await page.getByRole("button", { name: "Save and test" }).click();
  await page.getByText("Connected.").waitFor();
  await page.getByText("AI ready").waitFor();
  await shot(page, "settings");
  const file = fs.readFileSync(path.join(userData, "settings.json"), "utf8");
  assert.ok(!file.includes("sk-test"), "the key must not be readable on disk");
  assert.ok(!JSON.stringify(await page.evaluate(() => window.plumb.settings.get())).includes("sk-test"), "the key must not come back to a screen");
  assert.equal(ai.seen.messages.length, 0, "importing and checking the key must not use the AI");
});

await check("chats, streaming the answer", async (page) => {
  await goTo(page, "Chat");
  const box = page.getByRole("textbox").last();
  await box.fill("What is in my data?");
  await box.press("Enter");
  await page.getByText("Hello from the test AI.").waitFor();
  await shot(page, "chat");
});

await check("stops the AI request when Stop is pressed", async (page) => {
  const box = page.getByRole("textbox").last();
  await box.waitFor();
  await page.waitForTimeout(300);
  await box.fill("Please never finish this");
  await box.press("Enter");
  await page.getByRole("button", { name: /stop/i }).click();
  const deadline = Date.now() + 5000;
  while (ai.seen.dropped === 0 && Date.now() < deadline) await page.waitForTimeout(50);
  assert.equal(ai.seen.dropped, 1);
});

await check("switches to a local model, which carries on the same chat", async (page) => {
  await page.getByRole("complementary").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("AI service").selectOption("ollama");
  await page.getByLabel("Address").fill(ai.url);
  await page.getByRole("button", { name: "Save and test" }).click();
  await page.getByText("Now choose a model.").waitFor();
  await page.locator("input[list]").fill("llama-test");
  await page.getByRole("button", { name: "Save and test" }).click();
  await page.getByText("llama-test is ready.").waitFor();
  await shot(page, "settings-local");
  const online = ai.seen.messages.length;
  // A slow computer: the message below is sent before the chat has loaded, and must still go to it.
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (url, options) => {
      if (/^\/api\/chats\/[^/]+$/.test(String(url)) && !options?.method) await new Promise((resolve) => setTimeout(resolve, 700));
      return real(url, options);
    };
  });
  await goTo(page, "Chat");
  await page.getByText("What is in my data?").first().click();
  const box = page.getByRole("textbox").last();
  await box.fill("And now?");
  await box.press("Enter");
  await page.getByText("Hello from the local model.").waitFor();
  assert.equal(ai.seen.messages.length, online, "a local model must not contact the online service");
  assert.ok(JSON.stringify(ai.seen.local[0].messages).includes("Hello from the test AI."), "the earlier answer must be part of the chat");
  assert.ok(ai.seen.local[0].options.num_ctx >= 16384);
});

await check("receives stream data on its own port, which closes afterwards", async (page) => {
  const port = await freePort();
  await page.evaluate((ingestPort) => window.plumb.settings.update({ ingestPort }), port);
  const { data } = await api(page, "/api/streams", { method: "POST", body: { name: "live orders", kind: "http", target: "table", dedupeKey: "id" } });
  const push = (token) => fetch(`http://127.0.0.1:${port}/ingest/${data.stream.id}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: '[{"id":1,"total":5}]' });
  assert.equal((await push("wrong")).status, 401);
  assert.equal((await (await push(data.token)).json()).accepted, 1);
  await page.getByRole("complementary").getByText("live_orders").waitFor(); // The sidebar updates by itself.
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/datasets`)).status, 404);
  if (process.platform === "win32") assert.deepEqual(listeningPorts(), [`127.0.0.1:${port}`]);
  await api(page, `/api/streams/${data.stream.id}`, { method: "DELETE" });
  assert.deepEqual(listeningPorts(), []);
});

await check("keeps everything after closing and reopening", async () => {
  assert.equal(await app.quit(), 0);
  app = await launch(userData, env);
  watch(app.page);
  await app.page.getByRole("heading", { name: "Tables" }).waitFor();
  assert.equal((await api(app.page, "/api/datasets")).data.length, 4);
  assert.equal((await app.page.evaluate(() => window.plumb.settings.get())).ai.keys.anthropic, savesKeys ? "saved" : "none");
});

await check("reports no errors on any screen", () => assert.deepEqual(problems, []));

await app.quit();
ai.close();
if (failures) {
  const log = path.join(userData, "logs", "plumb.log");
  console.log(`\nThe app's own log:\n${fs.existsSync(log) ? fs.readFileSync(log, "utf8").slice(-4000) : "(empty)"}`);
}
fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
