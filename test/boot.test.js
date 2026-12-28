// Cold-start path: a fresh process with an existing Markdown bundle and an
// empty index must serve real search hits, and must say "not ready" rather
// than "no matches" before the index exists.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { startServer } from "../src/http/server.js";
import {
  configureKnowledge,
  searchConcepts,
  ensureIndexReady,
} from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/cli.js");

function seedBundle() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-boot-"));
  const dir = path.join(root, "knowledge");
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  for (const [rel, title, body] of [
    ["notes/refund.md", "Refund policy", "Refunds within thirty days."],
    ["notes/shipping.md", "Shipping policy", "Ships within two days."],
  ]) {
    fs.writeFileSync(
      path.join(dir, rel),
      `---\ntype: Reference\ntitle: ${title}\ndescription: ${title}\n---\n\n${body}\n`,
    );
  }
  return root;
}

test("HTTP startServer indexes an existing bundle on boot", async () => {
  const root = seedBundle();
  const server = startServer({ port: 0, dataDir: root, dbPath: path.join(root, "index.db") });
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/knowledge/search?q=refund`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(
      body.hits.some((h) => h.id === "notes/refund"),
      `cold-start search must hit, got ${JSON.stringify(body)}`,
    );

    const health = await (await fetch(`${base}/api/knowledge/health`)).json();
    assert.equal(health.indexReady, true);
    assert.equal(health.indexedConcepts, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("HTTP startServer can bind loopback only when host is specified", async () => {
  const root = seedBundle();
  const server = startServer({ port: 0, host: "127.0.0.1", dataDir: root, dbPath: path.join(root, "index.db") });
  await once(server, "listening");
  try {
    assert.equal(server.address().address, "127.0.0.1");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("HTTP serves the workbench UI at /workbench/ and redirects /", async () => {
  const root = seedBundle();
  const server = startServer({ port: 0, host: "127.0.0.1", dataDir: root, dbPath: path.join(root, "index.db") });
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const home = await fetch(`${base}/`, { redirect: "manual" });
    assert.equal(home.status, 302);
    assert.equal(home.headers.get("location"), "/workbench/");

    const page = await fetch(`${base}/workbench/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") || "", /text\/html/);
    const html = await page.text();
    assert.match(html, /知库 · 管理台/);
    assert.match(html, /app\.js/);

    const appJs = await fetch(`${base}/workbench/app.js`);
    assert.equal(appJs.status, 200);
    assert.match(appJs.headers.get("content-type") || "", /javascript/);

    const api = await fetch(`${base}/api/knowledge/health`);
    assert.equal(api.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("search before readiness is not-ready, not an empty hit list", () => {
  const root = seedBundle();
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  assert.throws(() => searchConcepts("refund"), /knowledge_index_not_ready/);
  ensureIndexReady();
  assert.ok(searchConcepts("refund").some((h) => h.id === "notes/refund"));
});

test("ensureIndexReady does not rebuild an already-ready index", () => {
  const root = seedBundle();
  const port = createNodeSqlitePort(path.join(root, "index.db"));
  let rebuilds = 0;
  const replace = port.replaceKnowledgeIndex.bind(port);
  port.replaceKnowledgeIndex = (...args) => {
    rebuilds += 1;
    return replace(...args);
  };
  configureKnowledge({ knowledgeDir: path.join(root, "knowledge"), storagePort: port });
  const first = ensureIndexReady();
  assert.equal(rebuilds, 1);
  const second = ensureIndexReady();
  assert.equal(rebuilds, 1, "second boot must not full-rebuild");
  assert.equal(first.indexedConcepts, 2);
  assert.equal(second.indexReady, true);
});

test("same-count content change rebuilds the index", () => {
  const root = seedBundle();
  const port = createNodeSqlitePort(path.join(root, "index.db"));
  configureKnowledge({ knowledgeDir: path.join(root, "knowledge"), storagePort: port });
  ensureIndexReady();
  assert.ok(searchConcepts("refund").some((h) => h.id === "notes/refund"));

  const file = path.join(root, "knowledge", "notes", "refund.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("thirty days", "ninety days"));

  const status = ensureIndexReady();
  assert.equal(status.indexedConcepts, 2, "same file count");
  assert.ok(status.indexReady);
  assert.ok(searchConcepts("ninety").some((h) => h.id === "notes/refund"), "new body must be searchable");
  assert.equal(searchConcepts("thirty").some((h) => h.id === "notes/refund"), false, "old body must be gone");
});

test("delete one page and add one page keeps the index aligned", () => {
  const root = seedBundle();
  const port = createNodeSqlitePort(path.join(root, "index.db"));
  configureKnowledge({ knowledgeDir: path.join(root, "knowledge"), storagePort: port });
  ensureIndexReady();

  fs.rmSync(path.join(root, "knowledge", "notes", "refund.md"));
  fs.writeFileSync(
    path.join(root, "knowledge", "notes", "returns.md"),
    "---\ntype: Reference\ntitle: Returns\ndescription: Returns\n---\n\nReturns within ninety days.\n",
  );

  const status = ensureIndexReady();
  assert.equal(status.indexedConcepts, 2);
  assert.ok(searchConcepts("returns").some((h) => h.id === "notes/returns"), "added page searchable");
  assert.equal(searchConcepts("refund").some((h) => h.id === "notes/refund"), false, "deleted page must not hit");
});

test("residual index rows are rebuilt away", () => {
  const root = seedBundle();
  const port = createNodeSqlitePort(path.join(root, "index.db"));
  configureKnowledge({ knowledgeDir: path.join(root, "knowledge"), storagePort: port });
  ensureIndexReady();

  fs.rmSync(path.join(root, "knowledge", "notes", "refund.md"));
  const status = ensureIndexReady();
  assert.equal(status.indexedConcepts, 1, "row for the deleted file must be dropped");
  assert.equal(searchConcepts("refund").some((h) => h.id === "notes/refund"), false);
});

test("MCP stdio boot searches an existing bundle", async () => {
  const root = seedBundle();
  const child = spawn(process.execPath, [CLI, "mcp", "--data-dir", root], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  child.stdin.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "search_knowledge", arguments: { query: "refund" } },
    }) + "\n",
  );
  try {
    await waitFor(() => out.includes("notes/refund") || out.includes("No matches"), 5000);
    assert.match(out, /notes\/refund/, `MCP cold-start search must hit, got ${out}`);
  } finally {
    child.kill();
  }
});

function waitFor(predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error("timed out"));
      setTimeout(tick, 25);
    };
    tick();
  });
}
