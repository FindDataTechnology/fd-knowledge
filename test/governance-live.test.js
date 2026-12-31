// us-mkf-governance-live — search ledger and explicit stale annotation (2026-12-31).
//
// Measured defect: `/api/knowledge/metrics` reported search.total=0 and
// citationRate=null on a 387-page live bundle. `recordKnowledgeSearch` existed
// in the SQLite port but had ZERO callers in the whole repo, while
// `recordKnowledgeCitations` was called on every search. So the governance
// counters could never move no matter how many real searches happened.
// Separately, stale pages were silently filtered out of search results — safe,
// but an agent could not tell that an outdated answer had been withheld.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createKnowledgeApp } from "../src/http/server.js";
import { registerKnowledgeRoutes } from "../src/http/index.js";
import { configureKnowledge, createConcept, writeConcept } from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

async function boot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-gov-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  const app = createKnowledgeApp({ humanActor: () => "human:test" });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("real REST search increments the search ledger and citation rate", async () => {
  const { base, close } = await boot();
  try {
    const before = await (await fetch(`${base}/api/knowledge/metrics`)).json();
    assert.equal(before.search.total, 0, "precondition: a fresh bundle has no searches");
    assert.equal(before.search.citationRate, null);

    await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "notes/gov", type: "Note", title: "Governance ledger", body: "refund window is thirty days" }),
    });
    const res = await (await fetch(`${base}/api/knowledge/search?q=refund`)).json();
    assert.ok(res.hits.some((h) => h.id === "notes/gov"), "search must find the page");

    const after = await (await fetch(`${base}/api/knowledge/metrics`)).json();
    assert.equal(after.search.total, 1, "a real search must be recorded, not left at 0");
    assert.equal(after.search.withConceptHits, 1);
    assert.equal(after.search.citationRate, 1);
  } finally {
    await close();
  }
});

test("a stale page is not returned as a current answer and is explicitly named as excluded", async () => {
  const { base, close } = await boot();
  try {
    const staleAfter = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
    createConcept({ id: "notes/old-policy", type: "Note", title: "Old refund policy", body: "refund window is ninety days" });
    writeConcept({
      id: "notes/old-policy",
      frontmatter: { type: "Note", title: "Old refund policy", stale_after: staleAfter },
      body: "refund window is ninety days",
    });
    createConcept({ id: "notes/new-policy", type: "Note", title: "New refund policy", body: "refund window is thirty days" });

    const res = await (await fetch(`${base}/api/knowledge/search?q=refund`)).json();
    assert.ok(res.hits.some((h) => h.id === "notes/new-policy"), "the current page must be returned");
    assert.ok(!res.hits.some((h) => h.id === "notes/old-policy"), "the stale page must not be a current answer");
    assert.ok(res.excludedStale.some((h) => h.id === "notes/old-policy"), "the stale exclusion must be reported");
    assert.match(res.staleNotice, /1 stale page/, "the response must carry a human-readable stale notice");

    const withStale = await (await fetch(`${base}/api/knowledge/search?q=refund&includeStale=true`)).json();
    const old = withStale.hits.find((h) => h.id === "notes/old-policy");
    assert.ok(old && old.stale === true, "includeStale returns the page marked stale");
    assert.equal(withStale.excludedStale.length, 0);
  } finally {
    await close();
  }
});
