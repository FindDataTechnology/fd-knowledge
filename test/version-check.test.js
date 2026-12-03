import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts/check-knowledge-pkg.mjs");

test("version check passes on a matching pin and fails on a mismatch", () => {
  const ok = spawnSync(process.execPath, [SCRIPT, "--expected", "0.1.0"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);

  const bad = spawnSync(process.execPath, [SCRIPT, "--expected", "9.9.9"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /VERSION MISMATCH/);
});
