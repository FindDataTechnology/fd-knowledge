// Renaming a concept is a path move: every reference that named the old id —
// body links, related, and superseded_by — must move with it. Lint also has to
// judge the replacement chain itself: a dangling or cyclic superseded_by is not
// a current answer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureKnowledge,
  createConcept,
  getConcept,
  renameConcept,
  searchConcepts,
  writeConcept,
} from "../src/core/knowledge-store.js";
import { lintBundle } from "../src/core/knowledge-lint.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-rename-"));
  const dir = path.join(root, "knowledge");
  configureKnowledge({ knowledgeDir: dir, storagePort: createNodeSqlitePort(path.join(root, "index.db")) });
  return dir;
}

function writePage(dir, rel, frontmatter, body = "") {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const yaml = Object.entries(frontmatter)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");
  fs.writeFileSync(abs, `---\n${yaml}\n---\n${body}`);
}

test("rename rewrites related and superseded_by, not just body links", () => {
  setup();
  createConcept({ id: "notes/old", type: "Note", title: "Old", body: "old body" });
  createConcept({ id: "notes/ref", type: "Note", title: "Ref", body: "see [old](/notes/old.md)" });
  createConcept({
    id: "notes/sup",
    type: "Note",
    title: "Sup",
    body: "superseded",
  });
  const sup = getConcept("notes/sup");
  writeConcept({
    id: "notes/sup",
    frontmatter: { ...sup.frontmatter, status: "deprecated", related: ["notes/old"], superseded_by: "/notes/old" },
    body: sup.body,
  });

  renameConcept("notes/old", "notes/new");

  assert.match(getConcept("notes/ref").body, /\(\/notes\/new\.md\)/);
  const after = getConcept("notes/sup").frontmatter;
  assert.deepEqual(after.related, ["notes/new"]);
  assert.equal(after.superseded_by, "/notes/new");
});

test("lint reports a dangling superseded_by and a superseded cycle", () => {
  const dir = setup();
  writePage(dir, "a.md", { type: "Note", title: "A", status: "deprecated", superseded_by: "/b" });
  fs.writeFileSync(path.join(dir, "b.md"), "---\ntype: Note\ntitle: B\n---\nB\n");
  let report = lintBundle(dir);
  assert.equal(
    report.diagnostics.filter((d) => d.ruleId === "unresolved-superseded-by").length,
    0,
    "existing target is fine",
  );

  fs.rmSync(path.join(dir, "b.md"));
  report = lintBundle(dir);
  assert.ok(report.diagnostics.some((d) => d.ruleId === "unresolved-superseded-by"), "dangling target must warn");

  writePage(dir, "a.md", { type: "Note", title: "A", status: "deprecated", superseded_by: "/b" });
  writePage(dir, "b.md", { type: "Note", title: "B", status: "deprecated", superseded_by: "/a" });
  report = lintBundle(dir);
  const cycle = report.diagnostics.filter((d) => d.ruleId === "superseded-cycle");
  assert.ok(cycle.length > 0, "A<->B must be reported as a cycle");
  assert.equal(cycle[0].severity, "error");
});

test("search follows superseded_by to a stable concept, never returns a deprecated one", () => {
  setup();
  const add = (id, patch, body) => {
    createConcept({ id, type: "Note", title: id, body });
    const c = getConcept(id);
    writeConcept({ id, frontmatter: { ...c.frontmatter, ...patch }, body: c.body });
  };
  add("notes/c", { status: "stable" }, "needle terminal");
  add("notes/b", { status: "deprecated", superseded_by: "/notes/c" }, "needle middle");
  add("notes/a", { status: "deprecated", superseded_by: "/notes/b" }, "needle head");

  const hits = searchConcepts("needle");
  assert.ok(hits.some((h) => h.id === "notes/c"), "terminal replacement is the answer");
  assert.equal(hits.some((h) => h.id === "notes/a" || h.id === "notes/b"), false, "deprecated pages must not surface");
});

test("search does not surface a cyclic replacement chain as current", () => {
  setup();
  const add = (id, patch, body) => {
    createConcept({ id, type: "Note", title: id, body });
    const c = getConcept(id);
    writeConcept({ id, frontmatter: { ...c.frontmatter, ...patch }, body: c.body });
  };
  add("notes/a", { status: "deprecated", superseded_by: "/notes/b" }, "loopword alpha");
  add("notes/b", { status: "deprecated", superseded_by: "/notes/a" }, "loopword beta");

  assert.equal(searchConcepts("loopword").length, 0);
});
