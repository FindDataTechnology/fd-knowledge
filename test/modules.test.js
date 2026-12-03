import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { splitFrontmatter, dumpPage, trustTier, conceptIdFromRel, relFromConceptId } from "../src/core/knowledge-okf.js";
import { lintConcept, lintBundle } from "../src/core/knowledge-lint.js";
import { buildIndexMap, generateIndexMap } from "../src/core/knowledge-map.js";
import { exportBundle, importBundle } from "../src/core/knowledge-bundle-io.js";
import { publishPublicConcept, configureKnowledge, declareCitations, proposeReviewQueue, deleteConcept, writeConcept, getConcept, renameConcept } from "../src/core/knowledge-store.js";
import { setPublicDir, listPublicProjections, publicationEnabled, getPublicProjection } from "../src/core/knowledge-publication.js";
import { computeDigest, digestStatus } from "../src/core/knowledge-digest.js";
import { knowledgeMetrics } from "../src/core/knowledge-metrics.js";
import { listComputations } from "../src/core/knowledge-attest.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-modules-"));
  const dir = path.join(root, "knowledge");
  fs.mkdirSync(dir, { recursive: true });
  configureKnowledge({ knowledgeDir: dir, storagePort: createNodeSqlitePort(path.join(root, "index.db")) });
  return { root, dir };
}

function writePage(dir, rel, frontmatter, body) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, dumpPage({ frontmatter, body }));
}

test("OKF frontmatter round-trip and trust tiers", () => {
  const page = splitFrontmatter("---\ntype: Note\ntitle: Test\n---\nhello");
  assert.equal(page.frontmatter.type, "Note");
  assert.equal(page.body.trim(), "hello");
  assert.equal(trustTier({}), "unverified");
  assert.equal(trustTier({ verified: [{ by: "human:a@b", at: "2026-01-01" }] }), "human-reviewed");
  assert.equal(conceptIdFromRel("notes/a.md"), "notes/a");
  assert.equal(relFromConceptId("notes/a"), "notes/a.md");
});

test("lint flags a missing title and accepts a valid page", () => {
  assert.ok(lintConcept({ rel: "notes/x.md", frontmatter: {} }).some((d) => d.severity === "error"));
  const clean = lintConcept({ rel: "notes/x.md", frontmatter: { type: "Note", title: "X" }, body: "ok" });
  assert.equal(clean.filter((d) => d.severity === "error").length, 0);
});

test("map generation writes index and links", () => {
  const { dir } = setup();
  writePage(dir, "notes/a.md", { type: "Note", title: "A" }, "See [B](b.md)");
  writePage(dir, "notes/b.md", { type: "Note", title: "B" }, "B body");
  const map = generateIndexMap(dir);
  assert.ok(fs.existsSync(path.join(dir, "index.md")));
  assert.ok(map);
  const built = buildIndexMap(dir);
  assert.ok(built);
});

test("bundle export/import round-trip", () => {
  const { dir } = setup();
  writePage(dir, "notes/a.md", { type: "Note", title: "A" }, "A body");
  const archive = exportBundle(dir);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-import-"));
  const report = importBundle(archive, { bundleDir: target, mode: "overwrite" });
  assert.equal(report.ok, true);
  assert.ok(fs.existsSync(path.join(target, "notes/a.md")));
});

test("public publication writes a projection and hides internals", () => {
  const { root, dir } = setup();
  const pub = path.join(root, "public");
  setPublicDir(pub);
  assert.equal(publicationEnabled(), true);
  writePage(dir, "notes/pub.md", { type: "Note", title: "Public", audience: "public" }, "hello");
  const projected = publishPublicConcept("notes/pub");
  assert.ok(projected);
  const pages = listPublicProjections();
  assert.ok(pages.some((p) => p.id === "notes/pub"));
  assert.equal(JSON.stringify(pages).includes("verified_by"), false);
});

// Negative arm 1: on the old store this stayed 200 with the old body.
test("deleting a published page withdraws its public projection", () => {
  const { root, dir } = setup();
  setPublicDir(path.join(root, "public"));
  writePage(dir, "notes/gone.md", { type: "Note", title: "Gone", audience: "public" }, "old body");
  publishPublicConcept("notes/gone");
  assert.ok(getPublicProjection("notes/gone"));

  assert.equal(deleteConcept("notes/gone"), true);
  assert.equal(getPublicProjection("notes/gone"), null);
  assert.equal(listPublicProjections().some((p) => p.id === "notes/gone"), false);
  // withdraw is idempotent: the second delete reports "nothing to delete" only
  assert.equal(deleteConcept("notes/gone"), false);
});

// Negative arm 2: on the old store the anonymous projection kept the old body.
test("editing a published page refreshes its public projection", () => {
  const { root, dir } = setup();
  setPublicDir(path.join(root, "public"));
  writePage(dir, "notes/edit.md", { type: "Note", title: "Edit", audience: "public" }, "old body");
  publishPublicConcept("notes/edit");

  const concept = getConcept("notes/edit");
  writeConcept({ id: "notes/edit", frontmatter: concept.frontmatter, body: "new body" });
  assert.equal(getPublicProjection("notes/edit").body, "new body");
});

test("renaming a published page withdraws the old projection", () => {
  const { root, dir } = setup();
  setPublicDir(path.join(root, "public"));
  writePage(dir, "notes/old.md", { type: "Note", title: "Old", audience: "public" }, "body");
  publishPublicConcept("notes/old");
  renameConcept("notes/old", "notes/new");
  assert.equal(getPublicProjection("notes/old"), null);
  assert.equal(getPublicProjection("notes/new"), null);
});

test("digest, metrics, attestations and review queue read from the port", () => {
  setup();
  const digest = computeDigest({ bundleDir: process.env.KNOWLEDGE_DIR || path.resolve("knowledge") });
  assert.ok(digest && typeof digest === "object");
  assert.ok(digestStatus());
  const metrics = knowledgeMetrics();
  assert.ok(metrics && typeof metrics === "object");
  assert.ok(Array.isArray(listComputations()));
  assert.ok(proposeReviewQueue({}).proposals !== undefined || Array.isArray(proposeReviewQueue({})));
  declareCitations(["notes/missing"], { ref: "test" });
});

test("empty bundle lint is clean", () => {
  const { dir } = setup();
  assert.equal(lintBundle(dir).errorCount, 0);
});
