import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createKnowledgeApp } from "../src/http/server.js";
import { registerKnowledgeRoutes } from "../src/http/index.js";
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
  const app = createKnowledgeApp({ humanActor: () => "human:test" });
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

// Identity comes from an upstream auth layer in production; inject it here so
// the feed read route can be exercised with a real caller.
async function bootWithIdentity() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-http-auth-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    sharedDir: null,
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(null);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    if (email) req.user = { email: String(email), groups: [] };
    next();
  });
  registerKnowledgeRoutes({ app, humanActor: (req) => (req.user?.email ? `human:${req.user.email}` : "human:test") });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Feed reads must carry a feed identity and belong to the caller. A missing
// feedId must never widen to the whole account; another user's feedId must be
// refused. Old implementation returned full results / someone else's slice.
test("REST: feed read requires feedId and owner; never falls back to full search", async () => {
  const { base, close } = await bootWithIdentity();
  const as = (email, extra = {}) => ({ headers: { "x-test-user": email, ...extra } });
  try {
    const created = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "alice@example.com" },
      body: JSON.stringify({ id: "notes/contract", type: "Note", title: "Contract", body: "contract clause" }),
    });
    assert.equal(created.status, 201);
    assert.equal(
      (await fetch(`${base}/api/knowledge/pages/notes/contract/verify`, { method: "POST", ...as("alice@example.com") })).status,
      200,
    );
    const feedRes = await fetch(`${base}/api/knowledge/feeds`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "alice@example.com" },
      body: JSON.stringify({ id: "f1", label: "alice feed", slice: {} }),
    });
    assert.equal(feedRes.status, 201);

    // 1. no feedId => reject; old implementation returned the account's full hits.
    const noFeed = await fetch(`${base}/api/knowledge/feed/search?q=contract`, as("alice@example.com"));
    assert.equal(noFeed.status, 400);
    assert.equal((await noFeed.json()).results, undefined);

    // 2. another user's feedId => reject; old implementation returned the slice.
    const foreign = await fetch(`${base}/api/knowledge/feed/search?q=contract&feedId=f1`, as("bob@example.com"));
    assert.equal(foreign.status, 403);

    // 3. owner's feedId => works, still bounded by the slice.
    const own = await fetch(`${base}/api/knowledge/feed/search?q=contract&feedId=f1`, as("alice@example.com"));
    assert.equal(own.status, 200);
    assert.ok((await own.json()).results.some((r) => r.id === "notes/contract"));

    // 4. page read route enforces the same contract.
    const pageNoFeed = await fetch(`${base}/api/knowledge/feed/pages/notes/contract`, as("alice@example.com"));
    assert.equal(pageNoFeed.status, 400);
    const pageForeign = await fetch(`${base}/api/knowledge/feed/pages/notes/contract?feedId=f1`, as("bob@example.com"));
    assert.equal(pageForeign.status, 403);
    const pageOwn = await fetch(`${base}/api/knowledge/feed/pages/notes/contract?feedId=f1`, as("alice@example.com"));
    assert.equal(pageOwn.status, 200);
  } finally {
    await close();
  }
});

test("REST: local single-user mode manages feeds without forward_auth identity", async () => {
  const { base, close } = await boot();
  try {
    const createRes = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "notes/local-feed", type: "Reference", title: "Local feed page", body: "local mode needle" }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(
      (await fetch(`${base}/api/knowledge/pages/notes/local-feed/verify`, { method: "POST" })).status,
      200,
    );

    const feedRes = await fetch(`${base}/api/knowledge/feeds`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "local-feed", label: "local feed", slice: { min_trust: "human-reviewed" } }),
    });
    assert.equal(feedRes.status, 201);

    const list = await (await fetch(`${base}/api/knowledge/feeds`)).json();
    assert.ok(list.feeds.some((f) => f.id === "local-feed" && f.ownerScope === "test"));

    const read = await fetch(`${base}/api/knowledge/feed/search?q=needle&feedId=local-feed`);
    assert.equal(read.status, 200);
    assert.ok((await read.json()).results.some((r) => r.id === "notes/local-feed"));

    const del = await fetch(`${base}/api/knowledge/feeds/local-feed`, { method: "DELETE" });
    assert.equal(del.status, 200);
  } finally {
    await close();
  }
});

test("REST: updating a page persists tags and computation fields", async () => {
  const { base, close } = await boot();
  try {
    const create = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "notes/meta", type: "Concept", title: "Meta page", body: "body" }),
    });
    assert.equal(create.status, 201);
    const put = await fetch(`${base}/api/knowledge/pages/notes/meta`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Meta page",
        body: "body",
        tags: ["product", " public "],
        computation: "bundle.concept-count",
        runtime: "bundle-stats",
      }),
    });
    assert.equal(put.status, 200);
    assert.deepEqual((await put.json()).page.tags, ["product", "public"]);
    const read = await (await fetch(`${base}/api/knowledge/pages/notes/meta`)).json();
    assert.equal(read.page.frontmatter.computation, "bundle.concept-count");
    assert.equal(read.page.frontmatter.runtime, "bundle-stats");
    const clear = await fetch(`${base}/api/knowledge/pages/notes/meta`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Meta page", body: "body", runtime: "" }),
    });
    assert.equal(clear.status, 200);
    const cleared = await (await fetch(`${base}/api/knowledge/pages/notes/meta`)).json();
    assert.equal(cleared.page.frontmatter.runtime, undefined);
  } finally {
    await close();
  }
});
