// us-mkf-index-self-connect — structural reachability (2026-12-31).
//
// Measured defect: on the live bundle, 184/184 experience pages were orphans
// (186/387 total) even though `experience/index` listed every one of them.
// Two independent bugs produced it:
//   1. `writeKnowledgeIndex` emitted backtick slugs (`\`slug\``) — extractLinks()
//      only recognises `[text](target)`, so the index created no graph edges.
//   2. `generateIndexMap` (which writes the root `index.md` that lintBundle uses
//      for reachability) was called only from POST /import and POST /map, never
//      from ordinary writes. Root map froze at its last import, listing 3 pages.
//
// This test pins #2 at the store boundary, and #1 via the link syntax contract.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureKnowledge,
  createConcept,
  knowledgeDir,
} from "../src/core/knowledge-store.js";
import { lintBundle } from "../src/core/knowledge-lint.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-map-"));
  configureKnowledge({ knowledgeDir: path.join(root, "knowledge"), storagePort: createNodeSqlitePort(path.join(root, "index.db")) });
  return root;
}

test("creating a concept refreshes the generated root index.md so it is not an orphan", () => {
  // Pre-fix: createConcept called rebuildIndex() but never generateIndexMap(),
  // so root index.md either did not exist or was stale → orphan warning.
  const root = setup();
  try {
    createConcept({ id: "experience/some-slug", type: "Note", title: "Some slug", body: "body" });
    const rootMap = fs.readFileSync(path.join(knowledgeDir(), "index.md"), "utf8");
    assert.match(rootMap, /\[Some slug\]\(\/experience\/some-slug\.md\)/, "root map must contain a link to the new page");
    const report = lintBundle(knowledgeDir());
    const orphanRels = report.diagnostics.filter((d) => d.ruleId === "orphan").map((d) => d.rel);
    assert.deepEqual(orphanRels, [], `no page should be an orphan after a normal write, saw ${orphanRels.join(", ")}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an index written as backtick slugs produces no inbound links (regression contract)", () => {
  // Pins the syntax the experience bridge MUST emit. A code span does not
  // create an edge; a markdown link does. If someone reverts the bridge to
  // `` `slug` ``, this contract states what breaks.
  const root = setup();
  try {
    createConcept({ id: "experience/a", type: "Note", title: "A", body: "A" });
    createConcept({ id: "experience/b", type: "Note", title: "B", body: "B" });
    const dir = knowledgeDir();
    // Replace the freshly generated root map with the old backtick-slug shape.
    fs.writeFileSync(path.join(dir, "index.md"), "# Knowledge Map\n\n- `experience/a` — A\n- `experience/b` — B\n");
    let orphans = lintBundle(dir).diagnostics.filter((d) => d.ruleId === "orphan").map((d) => d.rel);
    assert.equal(orphans.length, 2, "backtick slugs must NOT be counted as inbound links");

    // Now use the markdown-link shape the fixed bridge emits.
    fs.writeFileSync(path.join(dir, "index.md"),
      "# Knowledge Map\n\n- [`experience/a`](/experience/a.md) — A\n- [`experience/b`](/experience/b.md) — B\n");
    orphans = lintBundle(dir).diagnostics.filter((d) => d.ruleId === "orphan").map((d) => d.rel);
    assert.deepEqual(orphans, [], "markdown links must make both pages reachable");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
