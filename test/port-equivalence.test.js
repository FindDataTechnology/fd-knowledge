import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNodeSqlitePort, createBetterSqlitePort } from "../src/ports/index.js";

const PAGES = [
  { id: "notes/alpha", rel: "notes/alpha.md", type: "Note", title: "Alpha refund", body: "refunds within thirty days", status: "draft", trust: "unverified" },
  { id: "notes/beta", rel: "notes/beta.md", type: "Note", title: "Beta", body: "beta body", status: "stable", trust: "human-reviewed" },
  { id: "notes/cjk", rel: "notes/cjk.md", type: "Note", title: "退款政策", body: "三十天内可以退款", status: "stable", trust: "unverified" },
];
const LINKS = [
  { fromId: "notes/alpha", toId: "notes/beta", resolved: 1 },
  { fromId: "notes/cjk", toId: "notes/missing", resolved: 0 },
];

function tmpDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fdk-${name}-`));
  return path.join(dir, "index.db");
}

function exercise(port) {
  port.replaceKnowledgeIndex(PAGES, LINKS);
  // node:sqlite returns null-prototype row objects; better-sqlite3 returns
  // plain objects. Compare the observable fields, not the prototype.
  return JSON.parse(JSON.stringify({
    pages: port.listKnowledgePageRows().map((p) => p.id),
    links: port.listKnowledgeLinks(),
    backlinks: port.getKnowledgeBacklinks("notes/beta"),
    lexical: port.searchKnowledgeFts("refund").map((h) => h.id),
    trigram: port.searchKnowledgeFtsTrigram("退款").map((h) => h.id),
    like: port.likeKnowledgePages("%thirty%").map((h) => h.id),
  }));
}

test("node:sqlite port indexes and searches", () => {
  const port = createNodeSqlitePort(tmpDb("node"));
  const out = exercise(port);
  assert.deepEqual(out.pages, ["notes/alpha", "notes/beta", "notes/cjk"]);
  assert.deepEqual(out.links.map((l) => [l.fromId, l.toId, l.resolved]), [
    ["notes/alpha", "notes/beta", 1],
    ["notes/cjk", "notes/missing", 0],
  ]);
  assert.deepEqual(out.backlinks.map((b) => b.fromId), ["notes/alpha"]);
  assert.ok(out.lexical.includes("notes/alpha"));
  assert.ok(out.like.includes("notes/alpha"));
  port.close();
});

test("both ports give equivalent results", (t) => {
  let better;
  try {
    better = createBetterSqlitePort(tmpDb("better"));
  } catch {
    t.skip("better-sqlite3 not installed");
    return;
  }
  const node = createNodeSqlitePort(tmpDb("node-eq"));
  const a = exercise(node);
  const b = exercise(better);
  assert.deepEqual(a, b);
  node.close();
  better.close();
});
