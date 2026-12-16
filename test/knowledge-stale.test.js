import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKnowledgeApp } from "../src/http/server.js";
import {
  configureKnowledge,
  createConcept,
  updateConceptFrontmatter,
  verifyConcept,
  listStaleConcepts,
  searchConcepts,
  proposeReviewQueue,
} from "../src/core/knowledge-store.js";
import { setPublicDir } from "../src/core/knowledge-publication.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-stale-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    sharedDir: null,
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(null);
  return root;
}

function makeConcept(id, { staleAfter, verified = false } = {}) {
  createConcept({ id, type: "Note", title: id, body: `body for ${id}` });
  if (staleAfter) updateConceptFrontmatter(id, { stale_after: staleAfter });
  if (verified) verifyConcept(id, "human:tester");
  return id;
}

test("listStaleConcepts sorts overdue pages descending with overdue_days and fields", () => {
  setup();
  const now = Date.now();
  // 3 days and 10 days past stale_after, with a buffer so whole-day floor is stable.
  const threeDaysAgo = new Date(now - 3 * DAY_MS - 60 * 60 * 1000).toISOString();
  const tenDaysAgo = new Date(now - 10 * DAY_MS - 60 * 60 * 1000).toISOString();
  makeConcept("notes/overdue-3", { staleAfter: threeDaysAgo });
  makeConcept("notes/overdue-10", { staleAfter: tenDaysAgo, verified: true });
  // Negative controls: no stale_after, and a future stale_after.
  makeConcept("notes/no-expiry");
  makeConcept("notes/fresh", { staleAfter: new Date(now + 5 * DAY_MS).toISOString() });

  const rows = listStaleConcepts({ now });
  assert.deepEqual(rows.map((r) => r.id), ["notes/overdue-10", "notes/overdue-3"]);
  assert.equal(rows[0].overdue_days, 10);
  assert.equal(rows[1].overdue_days, 3);
  assert.equal(rows[0].stale_after, tenDaysAgo);
  assert.equal(rows[1].stale_after, threeDaysAgo);
  assert.equal(rows[1].verifiedAt, null);
  assert.equal(typeof rows[0].verifiedAt, "string");
  assert.ok(rows[0].stale === true);

  // The default clock path sees the same real-data pages (criterion must fire
  // on real data, not only with an injected clock).
  const live = listStaleConcepts();
  assert.deepEqual(live.map((r) => r.id), ["notes/overdue-10", "notes/overdue-3"]);
  assert.deepEqual(live.map((r) => r.overdue_days), [10, 3]);
});

test("listStaleConcepts returns an empty array when no page is stale", () => {
  setup();
  const now = Date.now();
  makeConcept("notes/no-expiry");
  makeConcept("notes/fresh", { staleAfter: new Date(now + DAY_MS).toISOString() });
  assert.deepEqual(listStaleConcepts({ now }), []);
});

test("listStaleConcepts honors limit after sorting", () => {
  setup();
  const now = Date.now();
  makeConcept("notes/overdue-3", { staleAfter: new Date(now - 3 * DAY_MS - 60 * 60 * 1000).toISOString() });
  makeConcept("notes/overdue-10", { staleAfter: new Date(now - 10 * DAY_MS - 60 * 60 * 1000).toISOString() });
  const rows = listStaleConcepts({ now, limit: 1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "notes/overdue-10");
});

test("GET /api/knowledge/stale returns the stale list (limit honored, fresh excluded)", async () => {
  setup();
  const now = Date.now();
  makeConcept("notes/overdue-3", { staleAfter: new Date(now - 3 * DAY_MS - 60 * 60 * 1000).toISOString() });
  makeConcept("notes/overdue-10", { staleAfter: new Date(now - 10 * DAY_MS - 60 * 60 * 1000).toISOString() });
  makeConcept("notes/fresh", { staleAfter: new Date(now + 5 * DAY_MS).toISOString() });

  const app = createKnowledgeApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const all = await (await fetch(`${base}/api/knowledge/stale`)).json();
    assert.deepEqual(all.stale.map((r) => r.id), ["notes/overdue-10", "notes/overdue-3"]);
    assert.deepEqual(all.stale.map((r) => r.overdue_days), [10, 3]);

    const limited = await (await fetch(`${base}/api/knowledge/stale?limit=1`)).json();
    assert.deepEqual(limited.stale.map((r) => r.id), ["notes/overdue-10"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("GET /api/knowledge/stale returns an empty array with no stale pages", async () => {
  setup();
  makeConcept("notes/fresh", { staleAfter: new Date(Date.now() + 5 * DAY_MS).toISOString() });
  const app = createKnowledgeApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const body = await (await fetch(`${base}/api/knowledge/stale`)).json();
    assert.deepEqual(body.stale, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
// ── 1.2 search includeStale + review queue stale reason ─────────────────────

function makeSearchConcept(id, { staleAfter, body = "shared needle content" } = {}) {
  createConcept({ id, type: "Note", title: id, body });
  if (staleAfter) updateConceptFrontmatter(id, { stale_after: staleAfter });
}

test("searchConcepts excludes stale pages by default; includeStale returns them marked", () => {
  setup();
  const now = Date.now();
  makeSearchConcept("notes/stale", { staleAfter: new Date(now - 4 * DAY_MS).toISOString() });
  makeSearchConcept("notes/fresh", {
    staleAfter: new Date(now + 4 * DAY_MS).toISOString(),
    body: "shared needle content too",
  });
  // Negative control: no stale_after at all.
  makeSearchConcept("notes/no-expiry", { body: "shared needle content three" });

  const ids = (rows) => rows.map((h) => h.id);
  const dflt = searchConcepts("needle");
  assert.ok(ids(dflt).includes("notes/fresh"), "fresh page is searchable");
  assert.ok(ids(dflt).includes("notes/no-expiry"), "page without stale_after is searchable");
  assert.equal(ids(dflt).includes("notes/stale"), false, "stale page hidden by default");

  const withStale = searchConcepts("needle", { includeStale: true });
  const hit = withStale.find((h) => h.id === "notes/stale");
  assert.ok(hit, "includeStale returns the stale page");
  assert.equal(hit.stale, true, "stale hit is marked, not silently equal");
  assert.equal(withStale.find((h) => h.id === "notes/fresh")?.stale, false);
});

test("GET /api/knowledge/search hides stale by default and marks it with includeStale=true", async () => {
  setup();
  const now = Date.now();
  makeSearchConcept("notes/stale", { staleAfter: new Date(now - 4 * DAY_MS).toISOString() });
  makeSearchConcept("notes/fresh", {
    staleAfter: new Date(now + 4 * DAY_MS).toISOString(),
    body: "shared needle content too",
  });

  const app = createKnowledgeApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const dflt = await (await fetch(`${base}/api/knowledge/search?q=needle`)).json();
    assert.equal(dflt.hits.some((h) => h.id === "notes/stale"), false, "default excludes stale");
    assert.ok(dflt.hits.some((h) => h.id === "notes/fresh"));

    const all = await (await fetch(`${base}/api/knowledge/search?q=needle&includeStale=true`)).json();
    const hit = all.hits.find((h) => h.id === "notes/stale");
    assert.ok(hit, "includeStale=true returns the stale page");
    assert.equal(hit.stale, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("proposeReviewQueue names stale pages and drops them after verify", () => {
  setup();
  const now = Date.now();
  makeSearchConcept("notes/stale", {
    staleAfter: new Date(now - 6 * DAY_MS - 60 * 60 * 1000).toISOString(),
  });
  makeSearchConcept("notes/fresh", { staleAfter: new Date(now + 6 * DAY_MS).toISOString() });

  const before = proposeReviewQueue({});
  const staleProposal = before.find((p) => p.conceptId === "notes/stale");
  assert.ok(staleProposal, "stale page enters the review queue");
  assert.match(staleProposal.reason, /stale 6 days/);
  // Negative controls: the fresh page is not proposed for freshness, and a page
  // with no stale_after is not either.
  assert.equal(before.some((p) => p.conceptId === "notes/fresh"), false);

  verifyConcept("notes/stale", "human:tester");
  const after = proposeReviewQueue({});
  assert.equal(
    after.some((p) => p.conceptId === "notes/stale"),
    false,
    "a re-verification clears the stale reason",
  );
});
