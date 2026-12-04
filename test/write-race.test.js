// Concurrent read-modify-write across processes sharing one bundle. addLink
// reads the whole page, appends a link, and writes the whole page; without a
// bundle lock the later writer overwrites the earlier writer's link.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { configureKnowledge, createConcept, getConcept } from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

const storeUrl = new URL("../src/core/knowledge-store.js", import.meta.url).href;
const portsUrl = new URL("../src/ports/index.js", import.meta.url).href;

const CHILD = `
const { configureKnowledge, addLink } = await import(process.env.FDK_STORE);
const { createNodeSqlitePort } = await import(process.env.FDK_PORTS);
configureKnowledge({
  knowledgeDir: process.env.FDK_DIR,
  storagePort: createNodeSqlitePort(process.env.FDK_DB),
});
for (let i = 0; i < 5; i++) addLink(process.env.FDK_FROM, \`\${process.env.FDK_FROM}-\${process.env.FDK_TAG}-\${i}\`);
`;

function runChild(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", CHILD], {
      env: { ...process.env, FDK_STORE: storeUrl, FDK_PORTS: portsUrl, ...env },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`child ${env.FDK_TAG} exited ${code}: ${stderr}`))));
  });
}

test("concurrent addLink from several processes keeps every link", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-race-"));
  const dir = path.join(root, "knowledge");
  const db = path.join(root, "index.db");
  configureKnowledge({ knowledgeDir: dir, storagePort: createNodeSqlitePort(db) });
  createConcept({ id: "notes/shared", type: "Note", title: "Shared", body: "base" });

  const tags = ["a", "b", "c", "d", "e", "f"];
  await Promise.all(
    tags.map((tag) => runChild({ FDK_DIR: dir, FDK_DB: db, FDK_FROM: "notes/shared", FDK_TAG: tag })),
  );

  const body = getConcept("notes/shared").body;
  for (const tag of tags) {
    for (let i = 0; i < 5; i++) {
      assert.ok(
        body.includes(`[notes/shared-${tag}-${i}](/notes/shared-${tag}-${i}.md)`),
        `link ${tag}-${i} was lost`,
      );
    }
  }
});
