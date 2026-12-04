// Path containment for every id-addressed read/write/delete. A relative id is
// joined under the bundle root; `..`, absolute paths, and symlinks that resolve
// outside the bundle must be refused before any file is touched.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureKnowledge,
  createConcept,
  getConcept,
  deleteConcept,
  renameConcept,
  writeConcept,
} from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-traversal-"));
  const dir = path.join(root, "knowledge");
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  fs.mkdirSync(path.join(root, "shared"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "shared", "secret.md"),
    "---\ntype: Note\ntitle: secret\n---\n\nbundle-external secret\n",
    "utf8",
  );
  configureKnowledge({ knowledgeDir: dir, storagePort: createNodeSqlitePort(path.join(root, "index.db")) });
  return { root, dir, outside: path.join(root, "shared", "secret.md") };
}

test("traversal id cannot read, delete, write or rename outside the bundle", () => {
  const { outside } = setup();
  assert.equal(getConcept("../../shared/secret"), null, "read must not escape");
  assert.equal(deleteConcept("../../shared/secret"), false, "delete must be refused");
  assert.ok(fs.existsSync(outside), "file outside the bundle must survive");
  assert.throws(
    () => writeConcept({ id: "../../shared/secret", frontmatter: { type: "Note" }, body: "pwned" }),
    /invalid concept path/,
  );
  assert.match(fs.readFileSync(outside, "utf8"), /bundle-external secret/);
  assert.throws(() => renameConcept("../../shared/secret", "notes/x"), /does not exist|invalid concept path/);
  assert.throws(() => renameConcept("notes/a", "../../shared/evil"), /invalid concept path/);
});

test("absolute paths and symlinks escaping the bundle are refused", () => {
  const { dir, outside } = setup();
  assert.equal(getConcept(path.join(dir, "notes", "a")), null, "absolute id must be refused");
  assert.throws(() => writeConcept({ id: "/tmp/fdk-escape", frontmatter: { type: "Note" } }), /invalid concept path/);

  const link = path.join(dir, "notes", "link.md");
  fs.symlinkSync(outside, link);
  assert.equal(getConcept("notes/link"), null, "symlink escaping the bundle must not read");
  assert.equal(deleteConcept("notes/link"), false, "symlink escaping the bundle must not delete");
  assert.ok(fs.existsSync(outside), "symlink target outside the bundle must survive");
});

test("normal ids still read and write", () => {
  setup();
  const created = createConcept({ id: "notes/ok", type: "Note", title: "OK", body: "inside" });
  assert.equal(created.id, "notes/ok");
  assert.match(getConcept("notes/ok").body, /inside/);
});
