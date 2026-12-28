import electronPath from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { chromium } from "playwright";

const isMac = process.platform === "darwin";

export const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/**
 * Starts the app with its own data folder and connects to its window. Pass PLUMB_APP to
 * test an installed copy; its safety settings rule out Playwright's usual Electron launcher.
 */
export async function launch(userData, env = {}) {
  const debugPort = await freePort();
  const installed = process.env.PLUMB_APP;
  // The last two keep the page drawing while other windows cover it.
  const flags = ["--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion", `--user-data-dir=${userData}`, `--remote-debugging-port=${debugPort}`, ...(process.platform === "linux" ? ["--no-sandbox"] : []), ...(isMac ? ["--use-mock-keychain"] : [])];
  const childEnv = { ...process.env, ...env };
  for (const name of ["ELECTRON_RUN_AS_NODE", "ANTHROPIC_AUTH_TOKEN"]) delete childEnv[name];
  if (!("ANTHROPIC_API_KEY" in env)) delete childEnv.ANTHROPIC_API_KEY;
  const child = spawn(installed ?? electronPath, installed ? flags : [path.resolve("."), ...flags], { env: childEnv, stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const deadline = Date.now() + 30_000;
  let browser;
  while (!browser) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    } catch (error) {
      if (Date.now() > deadline) {
        child.kill();
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  page.setDefaultTimeout(10_000);
  await page.waitForFunction(() => "plumb" in window, null, { timeout: 15_000 });
  const { dataFolder } = await page.evaluate(() => window.plumb.settings.get());
  // Real paths, because the Mac temp folder is a link to another one.
  if (!path.resolve(dataFolder).startsWith(fs.realpathSync(userData)) && !path.resolve(dataFolder).startsWith(path.resolve(userData))) {
    child.kill();
    throw new Error(`The test app opened ${dataFolder} instead of its own folder, so it was stopped.`);
  }
  return {
    page,
    pid: child.pid,
    debugPort,
    /** Picks a real file on disk. Playwright's own way sends only its contents. */
    async pickFiles(selector, files) {
      const session = await context.newCDPSession(page);
      const { root } = await session.send("DOM.getDocument");
      const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      await session.send("DOM.setFileInputFiles", { nodeId, files });
      await session.detach();
    },
    /** Closes the window as a user would, then waits for the app to finish. */
    async quit() {
      // Mac apps stay open after their last window closes, so ask that one to quit.
      if (isMac) await browser.newBrowserCDPSession().then((session) => session.send("Browser.close")).catch(() => {});
      else await page.close().catch(() => {});
      const timer = setTimeout(() => child.kill(), 15_000);
      const code = await exited;
      clearTimeout(timer);
      await browser.close().catch(() => {});
      return code;
    },
  };
}
