import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKnowledgeApp } from "../src/http/server.js";
import {
  configureKnowledge,
  getConcept,
  listConcepts,
  searchConcepts,
} from "../src/core/knowledge-store.js";
import { setPublicDir } from "../src/core/knowledge-publication.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

async function boot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-promote-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    sharedDir: null,
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(null);
  const app = createKnowledgeApp({ humanActor: () => "human:test" });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { root, base, close: () => new Promise((resolve) => server.close(resolve)) };
}

function post(url, body) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("POST /api/knowledge/promote: draft with provenance, idempotent, hidden until verified", async () => {
  const { base, close } = await boot();
  try {
    const payload = {
      title: "退款需三日内确认",
      body: "退款结论 needleword 需在三日内确认。",
      sources: [
        { id: "mem-1", resource: "yongyi:pages/refund", title: "退款讨论" },
        { id: "mem-2", resource: "yongyi:pages/support", title: "客服记录" },
      ],
      promoted_from: "yongyi:pages/refund-decision",
      type: "Decision",
    };

    const res = await post(`${base}/api/knowledge/promote`, payload);
    assert.equal(res.status, 201);
    const first = await res.json();
    assert.equal(first.duplicate, false);
    assert.ok(first.id, "promote returns the candidate id");
    assert.equal(first.page.id, first.id);
    assert.equal(first.page.status, "draft");
    assert.equal(first.page.type, "Decision");
    assert.equal(first.page.title, payload.title);
    assert.deepEqual(first.page.frontmatter.sources, payload.sources);
    assert.equal(first.page.frontmatter.promoted_from, payload.promoted_from);
    assert.match(first.page.body, /needleword/);

    // Read-back through the REST surface and the store.
    const read = await (await fetch(`${base}/api/knowledge/pages/${first.id}`)).json();
    assert.equal(read.page.status, "draft");
    assert.equal(read.page.frontmatter.promoted_from, payload.promoted_from);
    assert.deepEqual(read.page.frontmatter.sources, payload.sources);
    const stored = getConcept(first.id);
    assert.equal(stored.status, "draft");
    assert.equal(stored.frontmatter.promoted_from, payload.promoted_from);

    // It entered the existing review queue.
    const queue = await (await fetch(`${base}/api/knowledge/review/queue`)).json();
    assert.ok(queue.proposals.some((p) => p.conceptId === first.id), "promoted draft is in review queue");

    // Hidden from default search before verify (REST + core).
    const hidden = await (await fetch(`${base}/api/knowledge/search?q=needleword`)).json();
    assert.equal(hidden.hits.some((h) => h.id === first.id), false);
    assert.equal(searchConcepts("needleword").some((h) => h.id === first.id), false);

    // Same promoted_from again: existing id + duplicate: true, no second page.
    const dupRes = await post(`${base}/api/knowledge/promote`, {
      ...payload,
      title: "重复提交的标题",
      body: "duplicate body",
    });
    assert.equal(dupRes.status, 200);
    const dup = await dupRes.json();
    assert.equal(dup.duplicate, true);
    assert.equal(dup.id, first.id);
    assert.equal(dup.page.title, payload.title, "duplicate does not overwrite existing candidate");
    assert.equal(
      listConcepts({ includeBody: false }).filter((c) => c.frontmatter?.promoted_from === payload.promoted_from).length,
      1,
    );

    // Negative control: a different promoted_from creates a second page.
    const secondRes = await post(`${base}/api/knowledge/promote`, {
      ...payload,
      title: "另一条记忆结论",
      body: "另一条结论 otherword 的内容。",
      promoted_from: "yongyi:pages/other-decision",
    });
    assert.equal(secondRes.status, 201);
    const second = await secondRes.json();
    assert.equal(second.duplicate, false);
    assert.notEqual(second.id, first.id);
    assert.equal(listConcepts({ includeBody: false }).length, 2);

    // Review accept (verify) makes the candidate visible and clears the queue row.
    const acceptRes = await post(`${base}/api/knowledge/review/accept/${first.id}`, {});
    assert.equal(acceptRes.status, 200);
    const accepted = await acceptRes.json();
    assert.equal(accepted.page.trust, "human-reviewed");
    const visible = await (await fetch(`${base}/api/knowledge/search?q=needleword`)).json();
    assert.ok(visible.hits.some((h) => h.id === first.id), "verified candidate is searchable via REST");
    assert.ok(searchConcepts("needleword").some((h) => h.id === first.id), "verified candidate is searchable in core");
    const queueAfter = await (await fetch(`${base}/api/knowledge/review/queue`)).json();
    assert.equal(queueAfter.proposals.some((p) => p.conceptId === first.id), false);

    // Direct verify on the other promoted draft also makes it visible.
    assert.equal(searchConcepts("otherword").some((h) => h.id === second.id), false);
    const verifyRes = await post(`${base}/api/knowledge/pages/${second.id}/verify`, {});
    assert.equal(verifyRes.status, 200);
    assert.ok(searchConcepts("otherword").some((h) => h.id === second.id));
  } finally {
    await close();
  }
});

test("POST /api/knowledge/promote rejects missing/invalid input without writing a page", async () => {
  const { base, close } = await boot();
  try {
    const bad = [
      { body: "no title", sources: [], promoted_from: "yongyi:pages/a" },
      { title: "No origin", body: "x", sources: [] },
      { title: "Bad sources", body: "x", sources: "not-an-array", promoted_from: "yongyi:pages/b" },
    ];
    for (const body of bad) {
      const res = await post(`${base}/api/knowledge/promote`, body);
      assert.equal(res.status, 400);
      const json = await res.json();
      assert.ok(json.error);
    }
    assert.equal(listConcepts({ includeBody: false }).length, 0);
  } finally {
    await close();
  }
});