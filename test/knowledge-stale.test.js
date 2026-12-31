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
  declareCitations,
  getStoragePort,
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

test("listStaleConcepts includes a page exactly at stale_after with overdue_days 0, ties ordered by id", () => {
  setup();
  const now = Date.now() - 60 * 60 * 1000;
  const sameExpiry = new Date(now).toISOString();
  // now === stale_after: the boundary belongs to the stale side (isStale uses >=).
  makeConcept("notes/at-boundary", { staleAfter: sameExpiry });
  // Two pages equally overdue: deterministic id-ascending order.
  const tied = new Date(now - 2 * DAY_MS).toISOString();
  makeConcept("notes/tie-b", { staleAfter: tied });
  makeConcept("notes/tie-a", { staleAfter: tied });

  const rows = listStaleConcepts({ now });
  const boundary = rows.find((r) => r.id === "notes/at-boundary");
  assert.ok(boundary, "a page exactly at stale_after is stale");
  assert.equal(boundary.overdue_days, 0);
  assert.deepEqual(
    rows.filter((r) => r.id.startsWith("notes/tie-")).map((r) => r.id),
    ["notes/tie-a", "notes/tie-b"],
  );
});

test("GET /api/knowledge/stale returns the stale list (limit honored, fresh excluded)", async () => {
  setup();
  const now = Date.now();
  const tenDaysAgo = new Date(now - 10 * DAY_MS - 60 * 60 * 1000).toISOString();
  makeConcept("notes/overdue-3", { staleAfter: new Date(now - 3 * DAY_MS - 60 * 60 * 1000).toISOString() });
  makeConcept("notes/overdue-10", { staleAfter: tenDaysAgo, verified: true });
  makeConcept("notes/fresh", { staleAfter: new Date(now + 5 * DAY_MS).toISOString() });

  const app = createKnowledgeApp({ humanActor: () => "human:test" });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const all = await (await fetch(`${base}/api/knowledge/stale`)).json();
    assert.deepEqual(all.stale.map((r) => r.id), ["notes/overdue-10", "notes/overdue-3"]);
    assert.deepEqual(all.stale.map((r) => r.overdue_days), [10, 3]);

    const limited = await (await fetch(`${base}/api/knowledge/stale?limit=1`)).json();
    assert.deepEqual(limited.stale.map((r) => r.id), ["notes/overdue-10"]);

    // The HTTP row keeps the card's contract fields, not just id and days.
    const [first, second] = all.stale;
    assert.equal(first.overdue_days, 10);
    assert.equal(first.stale_after, tenDaysAgo);
    assert.equal(typeof first.verifiedAt, "string", "a verified page carries verifiedAt");
    assert.equal(second.verifiedAt, null, "an unverified page carries null");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("GET /api/knowledge/stale returns an empty array with no stale pages", async () => {
  setup();
  makeConcept("notes/fresh", { staleAfter: new Date(Date.now() + 5 * DAY_MS).toISOString() });
  const app = createKnowledgeApp({ humanActor: () => "human:test" });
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

  const app = createKnowledgeApp({ humanActor: () => "human:test" });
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

// ── 2.1 review block: staleness must be judged live, not from the index column
//
// The index `stale` column freezes at write time. A page whose `stale_after`
// passes afterwards stays 0 in the index — every read surface must still call
// it stale. These tests use the real clock and real elapsed time; an injected
// `now` would mask exactly this bug.

test("search judges staleness live when stale_after passes after the last write", async () => {
  setup();
  makeSearchConcept("notes/crossing", { body: "crossing needle" });
  // Written as fresh, then crosses ~0.5s later with no further write.
  updateConceptFrontmatter("notes/crossing", {
    stale_after: new Date(Date.now() + 500).toISOString(),
  });
  assert.equal(getStoragePort().getKnowledgePageRow("notes/crossing").stale, 0, "index column is frozen fresh");
  await new Promise((r) => setTimeout(r, 900));

  const dflt = searchConcepts("needle");
  assert.equal(dflt.some((h) => h.id === "notes/crossing"), false, "crossed page hidden by default");
  const all = searchConcepts("needle", { includeStale: true });
  const hit = all.find((h) => h.id === "notes/crossing");
  assert.ok(hit, "includeStale returns the crossed page");
  assert.equal(hit.stale, true, "crossed page is marked stale from live frontmatter");
});

test("proposeReviewQueue judges staleness live when stale_after passes after the last write", async () => {
  setup();
  makeSearchConcept("notes/crossing", { body: "body" });
  updateConceptFrontmatter("notes/crossing", {
    stale_after: new Date(Date.now() + 500).toISOString(),
  });
  assert.equal(getStoragePort().getKnowledgePageRow("notes/crossing").stale, 0, "index column is frozen fresh");
  await new Promise((r) => setTimeout(r, 900));

  const queue = proposeReviewQueue({});
  const p = queue.find((row) => row.conceptId === "notes/crossing");
  assert.ok(p, "crossed page enters the review queue");
  assert.match(p.reason, /stale 0 days/);
});

test("GET /api/knowledge/stale names a page that crossed stale_after after its last write", async () => {
  setup();
  makeSearchConcept("notes/crossing", { body: "body" });
  updateConceptFrontmatter("notes/crossing", {
    stale_after: new Date(Date.now() + 500).toISOString(),
  });
  await new Promise((r) => setTimeout(r, 900));

  const app = createKnowledgeApp({ humanActor: () => "human:test" });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const body = await (await fetch(`${base}/api/knowledge/stale`)).json();
    assert.deepEqual(body.stale.map((r) => r.id), ["notes/crossing"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("default search does not let a stale cluster starve fresh matches out of the window", () => {
  setup();
  const now = Date.now();
  for (let i = 0; i < 20; i++) {
    makeSearchConcept(`notes/stale-${i}`, {
      staleAfter: new Date(now - DAY_MS).toISOString(),
      body: "needle ".repeat(30),
    });
  }
  for (let i = 0; i < 5; i++) {
    makeSearchConcept(`notes/fresh-${i}`, { body: `needle fresh ${i}` });
  }
  const dflt = searchConcepts("needle", { limit: 10 });
  const fresh = dflt.filter((h) => h.id.startsWith("notes/fresh-"));
  assert.equal(dflt.some((h) => h.id.startsWith("notes/stale-")), false, "stale pages stay hidden");
  assert.equal(fresh.length, 5, "all fresh matches survive a stale-heavy FTS window");
});

test("proposeReviewQueue does not slice the stale page away behind a long citation list", () => {
  setup();
  for (let i = 0; i < 60; i++) {
    makeSearchConcept(`notes/cited-${i}`, { body: "x" });
    declareCitations([`notes/cited-${i}`], { ref: `r${i}` });
  }
  makeSearchConcept("notes/rot", {
    body: "x",
    staleAfter: new Date(Date.now() - 3 * DAY_MS).toISOString(),
  });
  const queue = proposeReviewQueue({});
  assert.equal(queue.length, 50, "limit still honored");
  const rot = queue.find((p) => p.conceptId === "notes/rot");
  assert.ok(rot, "stale page is in the first page of the queue");
  assert.match(rot.reason, /stale 3 days/);
});
