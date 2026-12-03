import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureKnowledge,
  createConcept,
  getConcept,
  searchConcepts,
  rebuildIndex,
  createFeed,
  getFeed,
  updateFeed,
  rotateFeed,
  deleteFeed,
  listConcepts,
} from "../src/core/knowledge-store.js";
import { lintBundle } from "../src/core/knowledge-lint.js";
import { setPublicDir } from "../src/core/knowledge-publication.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-core-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(null);
  return root;
}

test("create, read and search a concept", () => {
  setup();
  const created = createConcept({
    id: "notes/refund",
    type: "Reference",
    title: "Refund policy",
    description: "How refunds work",
    body: "Refunds are accepted within thirty days of purchase.",
    by: "human:test",
  });
  assert.equal(created.id, "notes/refund");
  assert.equal(created.status, "draft");

  const read = getConcept("notes/refund");
  assert.match(read.body, /thirty days/);
  assert.equal(read.title, "Refund policy");

  const hits = searchConcepts("refund");
  assert.ok(hits.some((h) => h.id === "notes/refund"), "lexical search finds the concept");
});

test("rebuildIndex indexes every concept", () => {
  setup();
  createConcept({ id: "notes/a", type: "Note", title: "Alpha", body: "alpha body" });
  createConcept({ id: "notes/b", type: "Note", title: "Beta", body: "beta body" });
  const rebuilt = rebuildIndex();
  assert.equal(rebuilt.pages, 2);
  assert.deepEqual(listConcepts({ includeBody: false }).map((c) => c.id).sort(), ["notes/a", "notes/b"]);
});

test("lint reports a clean bundle", () => {
  const root = setup();
  createConcept({ id: "notes/clean", type: "Note", title: "Clean", body: "ok" });
  const report = lintBundle(path.join(root, "knowledge"));
  assert.equal(report.errorCount, 0);
});

test("feed lifecycle: create, update, rotate, delete", () => {
  setup();
  const feed = createFeed({ id: "f1", ownerScope: "human:test", label: "test feed", slice: {} });
  assert.equal(feed.id, "f1");
  assert.equal(getFeed("f1").label, "test feed");

  const updated = updateFeed("f1", { label: "renamed" });
  assert.equal(updated.label, "renamed");

  const rotated = rotateFeed("f1");
  assert.equal(rotated.oldId, "f1");
  assert.notEqual(rotated.newFeed.id, "f1");
  assert.equal(getFeed("f1").disabledAt !== null, true);

  assert.equal(deleteFeed(rotated.newFeed.id), true);
  assert.equal(getFeed(rotated.newFeed.id), null);
});
