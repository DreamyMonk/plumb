import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** One folder holds every test file's data, so a run leaves nothing behind. */
export default function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plumb-test-"));
  process.env.PLUMB_TEST_ROOT = root;
  return () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
