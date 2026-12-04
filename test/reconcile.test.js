// Startup reconcile must only reap document-ingest projections. A user can
// create pages in the `sources` space through POST /api/knowledge/pages and
// write_page, so an id-prefix match alone would silently delete human work.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureKnowledge,
  createConcept,
  getConcept,
  projectDocument,
  reconcileSourceProjections,
} from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-reconcile-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  return root;
}

test("reconcile keeps a human-authored sources/ page", () => {
  setup();
  createConcept({ id: "sources/manual", type: "Note", title: "My notes", body: "keep me", by: "human:test" });
  reconcileSourceProjections([]);
  assert.ok(getConcept("sources/manual"), "human page survived reconcile");
});

test("reconcile deletes a document projection whose doc is gone", () => {
  setup();
  const doc = { id: "doc-gone", name: "gone.pdf", addedAt: new Date().toISOString() };
  projectDocument(doc);
  assert.ok(getConcept("sources/doc-gone"));
  reconcileSourceProjections([]);
  assert.equal(getConcept("sources/doc-gone"), null, "orphan projection reaped");
});

test("reconcile keeps a live document projection", () => {
  setup();
  const doc = { id: "doc-live", name: "live.pdf", addedAt: new Date().toISOString() };
  projectDocument(doc);
  reconcileSourceProjections([{ id: "doc-live" }]);
  assert.ok(getConcept("sources/doc-live"), "live projection kept");
});
