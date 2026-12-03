import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKnowledgeApp } from "../src/http/server.js";
import { configureKnowledge } from "../src/core/knowledge-store.js";
import { setPublicDir } from "../src/core/knowledge-publication.js";
import { createNodeSqlitePort } from "../src/ports/index.js";
import { dumpPage } from "../src/core/knowledge-okf.js";

async function boot({ sharedDir = null, publicDir = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-http-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    sharedDir,
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(publicDir);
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

// Negative arms through the public surface: an author can withdraw their own
// projection, a stranger cannot, and deleting the page 404s the anonymous read.
test("REST: author withdraws own projection; delete withdraws; stranger 403", async () => {
  const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-shared-"));
  fs.mkdirSync(path.join(sharedDir, "notes"), { recursive: true });
  fs.writeFileSync(
    path.join(sharedDir, "notes/shared.md"),
    dumpPage({ frontmatter: { type: "Note", title: "Shared" }, body: "shared body" }),
  );
  const { base, close } = await boot({ sharedDir, publicDir: fs.mkdtempSync(path.join(os.tmpdir(), "fdk-pub-")) });
  try {
    const create = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "notes/mine", type: "Note", title: "Mine", body: "v1", audience: "team" }),
    });
    assert.equal(create.status, 201);
    assert.equal((await fetch(`${base}/api/knowledge/pages/notes/mine/publish-public`, { method: "POST" })).status, 200);

    // Anonymous read serves the projection.
    const anon1 = await fetch(`${base}/api/knowledge/public/pages/notes/mine`);
    assert.equal(anon1.status, 200);
    assert.equal((await anon1.json()).page.body, "v1");

    // Editing syncs the public body (negative arm 2).
    await fetch(`${base}/api/knowledge/pages/notes/mine`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Mine", body: "v2" }),
    });
    assert.equal((await (await fetch(`${base}/api/knowledge/public/pages/notes/mine`)).json()).page.body, "v2");

    // Author (no platform group) withdraws their own projection.
    assert.equal((await fetch(`${base}/api/knowledge/pages/notes/mine/publish-public`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${base}/api/knowledge/public/pages/notes/mine`)).status, 404);

    // A page in the shared bundle is not "own": a stranger cannot withdraw it.
    assert.equal((await fetch(`${base}/api/knowledge/pages/notes/shared/publish-public`, { method: "DELETE" })).status, 403);

    // Deleting the source withdraws the projection (negative arm 1).
    assert.equal((await fetch(`${base}/api/knowledge/pages/notes/mine/publish-public`, { method: "POST" })).status, 200);
    assert.equal((await fetch(`${base}/api/knowledge/public/pages/notes/mine`)).status, 200);
    assert.equal((await fetch(`${base}/api/knowledge/pages/notes/mine`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${base}/api/knowledge/public/pages/notes/mine`)).status, 404);
  } finally {
    await close();
  }
});
