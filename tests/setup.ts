import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The engine refuses to start without a data folder, so each test file gets its own.
// Tests that need one of their own set it before importing the engine.
process.env.PLUMB_DATA_DIR ??= fs.mkdtempSync(path.join(process.env.PLUMB_TEST_ROOT ?? os.tmpdir(), "data-"));
process.env.PLUMB_SAMPLES_DIR ??= path.resolve("resources/samples");
