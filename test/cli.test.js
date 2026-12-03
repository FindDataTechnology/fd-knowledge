import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/cli.js");

function run(args, dataDir) {
  return spawnSync(process.execPath, [CLI, ...args, "--data-dir", dataDir], { encoding: "utf8" });
}

test("CLI: create, get and search in a clean data dir", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-cli-"));

  const created = run(["create", "--id", "notes/cli", "--type", "Reference", "--title", "CLI refunds", "--body", "refunds within thirty days"], dataDir);
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /notes\/cli/);

  const got = run(["get", "notes/cli"], dataDir);
  assert.equal(got.status, 0, got.stderr);
  assert.match(got.stdout, /thirty days/);

  const search = run(["search", "refund"], dataDir);
  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stdout, /notes\/cli/);
});

test("CLI --help exits zero", () => {
  const result = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /knowledge serve/);
});
