import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKnowledgeApp } from "../src/http/server.js";
import { configureKnowledge } from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

async function boot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-http-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  const app = createKnowledgeApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("REST: create, list, read, search, health, metrics, graph", async () => {
  const { base, close } = await boot();
  try {
    const createRes = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "notes/http", type: "Reference", title: "HTTP refunds", body: "refunds within thirty days" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.page.id, "notes/http");

    const pages = await (await fetch(`${base}/api/knowledge/pages`)).json();
    assert.ok(pages.pages.some((p) => p.id === "notes/http"));

    const read = await (await fetch(`${base}/api/knowledge/pages/notes/http`)).json();
    assert.match(read.page.body, /thirty days/);

    const search = await (await fetch(`${base}/api/knowledge/search?q=refund`)).json();
    assert.ok(search.hits.some((h) => h.id === "notes/http"));

    const health = await (await fetch(`${base}/api/knowledge/health`)).json();
    assert.equal(typeof health.errorCount, "number");

    const metrics = await (await fetch(`${base}/api/knowledge/metrics`)).json();
    assert.ok(metrics && typeof metrics === "object");

    const graph = await (await fetch(`${base}/api/knowledge/graph`)).json();
    assert.ok(Array.isArray(graph.nodes));
  } finally {
    await close();
  }
});
