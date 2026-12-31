// us-mkf-index-self-connect — write-path scalability (2026-12-31).
//
// Measured defect: writeConcept/deleteConcept called rebuildIndex(), which
// walks every markdown file and re-inserts EVERY page into knowledge_fts and
// knowledge_fts_v2 (trigram). At 388 pages one PUT blocked the single-threaded
// HTTP server ~1s; a 184-page experience re-sync (the backlink rollout) piled
// requests up until reads timed out at 30s (curl /api/knowledge/health → 000).
// reindexConcept() reindexes only the concept that changed. These tests pin
// that the incremental index is scoped to one page, and that its end state is
// identical to a full rebuildIndex().

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureKnowledge,
  createConcept,
  writeConcept,
  deleteConcept,
  getConcept,
  searchConcepts,
  rebuildIndex,
  knowledgeDir,
} from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";
import { lintBundle } from "../src/core/knowledge-lint.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-incr-"));
  const port = createNodeSqlitePort(path.join(root, "index.db"));
  configureKnowledge({ knowledgeDir: path.join(root, "knowledge"), storagePort: port });
  return { root, port };
}

function hitIds(query) {
  return searchConcepts(query, { limit: 50 }).map((h) => h.id);
}

test("updating a concept replaces its FTS row: old text stops matching, new text matches, no duplicates", () => {
  const { root } = setup();
  try {
    createConcept({ id: "notes/a", type: "Note", title: "Refund policy", body: "refund zebra procedure" });
    assert.deepEqual(hitIds("zebra"), ["notes/a"]);
    const before = getConcept("notes/a");
    writeConcept({ id: "notes/a", frontmatter: before.frontmatter, body: "warranty unicorn procedure" });
    assert.deepEqual(hitIds("zebra"), [], "old body text must be gone from the index");
    assert.deepEqual(hitIds("unicorn"), ["notes/a"], "new body text must be indexed");
    assert.equal(hitIds("procedure").filter((id) => id === "notes/a").length, 1, "one hit per page, never duplicated");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("creating a page resolves inbound links that were written before the target existed", () => {
  const { root } = setup();
  try {
    createConcept({ id: "notes/a", type: "Note", title: "Alpha", body: "see [Beta](/notes/b.md)" });
    assert.equal(getConcept("notes/b"), null);
    createConcept({ id: "notes/b", type: "Note", title: "Beta", body: "beta body" });
    const b = getConcept("notes/b");
    assert.deepEqual(b.backlinks.map((x) => x.fromId), ["notes/a"], "inbound link must flip to resolved when B appears");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("deleting a concept removes its page row, FTS rows and unresolved inbound links", () => {
  const { root } = setup();
  try {
    createConcept({ id: "notes/a", type: "Note", title: "Alpha", body: "see [Beta](/notes/b.md)" });
    createConcept({ id: "notes/b", type: "Note", title: "Beta", body: "beta exclusivetoken" });
    assert.ok(hitIds("exclusivetoken").includes("notes/b"), "the token is indexed before the delete");
    assert.equal(deleteConcept("notes/b"), true);
    assert.ok(!hitIds("exclusivetoken").includes("notes/b"), "deleted page must leave the FTS index");
    assert.equal(getConcept("notes/b"), null);
    assert.ok(getConcept("notes/a"), "unrelated page survives the delete");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("incremental index state equals a full rebuildIndex() after create + update + delete", () => {
  const { root, port } = setup();
  try {
    createConcept({ id: "notes/a", type: "Note", title: "Alpha", body: "alpha one [Beta](/notes/b.md)" });
    createConcept({ id: "notes/b", type: "Note", title: "Beta", body: "beta two" });
    createConcept({ id: "notes/c", type: "Note", title: "Gamma", body: "gamma three [Beta](/notes/b.md)" });
    const a = getConcept("notes/a");
    writeConcept({ id: "notes/a", frontmatter: a.frontmatter, body: "alpha revised [Gamma](/notes/c.md)" });
    deleteConcept("notes/b");

    const scan = () => {
      const pages = port.listKnowledgePageRows().map(({ updated_at, ...rest }) => rest);
      const links = port.listKnowledgeLinks();
      return {
        pages: JSON.stringify(pages),
        links: JSON.stringify(links),
        hits: JSON.stringify(["alpha", "gamma", "revised", "beta two"].map((q) => hitIds(q))),
      };
    };
    const incremental = scan();
    rebuildIndex();
    const full = scan();
    assert.equal(incremental.pages, full.pages, "page rows must match a full rebuild");
    assert.equal(incremental.links, full.links, "link rows must match a full rebuild");
    assert.equal(incremental.hits, full.hits, "search hits must match a full rebuild");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a single write reindexes one concept and never calls the full replaceKnowledgeIndex", () => {
  const { root, port } = setup();
  try {
    for (let i = 0; i < 20; i++) {
      createConcept({ id: `notes/n${i}`, type: "Note", title: `N${i}`, body: `body ${i}` });
    }
    let fullCalls = 0;
    let singleCalls = 0;
    const origReplace = port.replaceKnowledgeIndex.bind(port);
    const origUpsert = port.upsertKnowledgeConcept.bind(port);
    port.replaceKnowledgeIndex = (...args) => {
      fullCalls += 1;
      return origReplace(...args);
    };
    port.upsertKnowledgeConcept = (...args) => {
      singleCalls += 1;
      return origUpsert(...args);
    };
    createConcept({ id: "notes/one-more", type: "Note", title: "One more", body: "single" });
    assert.equal(fullCalls, 0, "a normal write must not trigger the O(bundle) replaceKnowledgeIndex");
    assert.equal(singleCalls, 1, "a normal write must reindex exactly the one concept written");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a nested index.md is an authored concept: links to it resolve and it collects backlinks", () => {
  // Pre-fix isReservedRel() matched by basename, so experience/index.md was
  // dropped from the concept set: every link to it became an unresolved-link
  // warning (184 of them on the live bundle) and its backlinks could never
  // resolve. Only the generated ROOT index.md / log.md are reserved.
  const { root } = setup();
  try {
    createConcept({ id: "experience/index", type: "Note", title: "Experience index", body: "index body" });
    createConcept({ id: "experience/a", type: "Note", title: "A", body: "back to [index](/experience/index.md)" });
    const idx = getConcept("experience/index");
    assert.deepEqual(idx.backlinks.map((x) => x.fromId), ["experience/a"]);
    const unresolved = lintBundle(knowledgeDir()).diagnostics.filter((d) => d.ruleId === "unresolved-link");
    assert.deepEqual(unresolved, [], "a link to a nested index must not warn");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
