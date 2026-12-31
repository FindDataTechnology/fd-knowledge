import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";
import { createKnowledgeApp } from "../src/http/server.js";
import { configureKnowledge } from "../src/core/knowledge-store.js";
import { setPublicDir } from "../src/core/knowledge-publication.js";
import { createNodeSqlitePort } from "../src/ports/index.js";
import { storeArtifact, readArtifact, artifactRefsOf, mimeForName } from "../src/core/knowledge-artifacts.js";

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

async function boot({ sharedDir = null, publicDir = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-art-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    sharedDir,
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(publicDir);
  const app = createKnowledgeApp({ humanActor: () => "human:test" });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}`, root, close: () => new Promise((r) => server.close(r)) };
}

const mkPage = async (base, body) => {
  const r = await fetch(`${base}/api/knowledge/pages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(r.status, 201);
  return (await r.json()).page;
};

test("storeArtifact: content-addressed, deduped, whitelist MIME, size cap", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-art-store-"));
  const bytes = Buffer.from("%PDF-1.4 fake");
  const a = storeArtifact({ dataDir, name: "onepager.pdf", bytes });
  assert.equal(a.ok, true);
  assert.equal(a.ref.sha256, sha(bytes));
  assert.equal(a.ref.mime, "application/pdf");
  const blob = path.join(dataDir, "artifacts", a.ref.sha256.slice(0, 2), a.ref.sha256);
  assert.ok(fs.existsSync(blob));
  // dedupe: same bytes twice → one blob, same ref
  const b = storeArtifact({ dataDir, name: "renamed.pdf", bytes });
  assert.equal(b.ref.sha256, a.ref.sha256);
  // MIME whitelist refuses unknown extensions
  assert.equal(storeArtifact({ dataDir, name: "x.exe", bytes }).code, "artifact_type_not_allowed");
  // size cap
  const small = storeArtifact({ dataDir, name: "big.pdf", bytes: Buffer.alloc(128), maxBytes: 64 });
  assert.equal(small.code, "artifact_too_large");
  // html is delivered as text/plain — never executable in our origin
  assert.equal(mimeForName("x.html"), "text/plain; charset=utf-8");
});

test("readArtifact: recomputes checksum; corrupt blob is refused", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-art-read-"));
  const bytes = Buffer.from("hello artifact");
  const { ref } = storeArtifact({ dataDir, name: "a.txt", bytes });
  assert.deepEqual(readArtifact({ dataDir, sha256: ref.sha256 }).bytes, bytes);
  // corrupt the blob → 引用不符即拒
  const blob = path.join(dataDir, "artifacts", ref.sha256.slice(0, 2), ref.sha256);
  fs.writeFileSync(blob, "tampered");
  assert.equal(readArtifact({ dataDir, sha256: ref.sha256 }).code, "artifact_corrupt");
  assert.equal(readArtifact({ dataDir, sha256: "../etc/passwd" }).code, "artifact_bad_hash");
});

test("artifactRefsOf: rejects malformed refs, normalizes names", () => {
  const refs = artifactRefsOf({ artifacts: [
    { sha256: "a".repeat(64) },
    { sha256: "not-hex" },
    { sha256: "b".repeat(64), name: "片.mp4", mime: "video/mp4", bytes: 10 },
    null,
  ] });
  assert.equal(refs.length, 2);
  assert.equal(refs[0].name, "a".repeat(12)); // defaults to short sha
  assert.equal(refs[1].mime, "video/mp4");
});

test("REST: upload → attach to page → fetch as reader; unreferenced sha is 404", async () => {
  const h = await boot();
  try {
    await mkPage(h.base, { id: "notes/with-asset", type: "Reference", title: "有附件的页", body: "body" });
    const bytes = Buffer.from("PNGDATA-not-really");
    // .png is whitelisted; this test only exercises the pipe, not the pixels
    const up = await fetch(`${h.base}/api/knowledge/artifacts?name=pic.png`, {
      method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes,
    });
    assert.equal(up.status, 201);
    const { artifact } = await up.json();
    assert.equal(artifact.sha256, sha(bytes));

    // not referenced yet → reader-facing GET is 404 (ACL: must be referenced by a readable page)
    assert.equal((await fetch(`${h.base}/api/knowledge/artifacts/${artifact.sha256}`)).status, 404);

    const attach = await fetch(`${h.base}/api/knowledge/pages/notes/with-asset/artifacts`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ artifacts: [artifact] }),
    });
    assert.equal(attach.status, 200);
    assert.equal((await attach.json()).page.artifacts[0].sha256, artifact.sha256);

    const got = await fetch(`${h.base}/api/knowledge/artifacts/${artifact.sha256}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.equal(got.headers.get("accept-ranges"), "bytes");
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes);

    // byte range: video players (Safari) require 206 + Content-Range for seeking
    const partial = await fetch(`${h.base}/api/knowledge/artifacts/${artifact.sha256}`, { headers: { Range: "bytes=0-3" } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), `bytes 0-3/${bytes.length}`);
    assert.equal(partial.headers.get("content-length"), "4");
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(0, 4));
    const suffix = await fetch(`${h.base}/api/knowledge/artifacts/${artifact.sha256}`, { headers: { Range: "bytes=-4" } });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get("content-range"), `bytes ${bytes.length - 4}-${bytes.length - 1}/${bytes.length}`);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(-4));
    const badRange = await fetch(`${h.base}/api/knowledge/artifacts/${artifact.sha256}`, { headers: { Range: "bytes=9999-" } });
    assert.equal(badRange.status, 416);
    assert.equal(badRange.headers.get("content-range"), `bytes */${bytes.length}`);

    // detach: page frontmatter no longer references the sha, so reader GET is 404
    const detach = await fetch(`${h.base}/api/knowledge/pages/notes/with-asset/artifacts/${artifact.sha256}`, {
      method: "DELETE",
    });
    assert.equal(detach.status, 200);
    assert.equal((await detach.json()).page.artifacts.length, 0);
    assert.equal((await fetch(`${h.base}/api/knowledge/artifacts/${artifact.sha256}`)).status, 404);
  } finally {
    await h.close();
  }
});

test("REST: anonymous public artifact only after publish-public; ACL page's artifacts stay private", async () => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-art-pub-"));
  const h = await boot({ publicDir });
  try {
    const mk = async (id, extra = {}) => {
      await mkPage(h.base, { id, type: "Reference", title: id, body: "b", ...extra });
      const bytes = Buffer.from(`bytes of ${id}`);
      const up = await fetch(`${h.base}/api/knowledge/artifacts?name=${id.replace(/\W/g, "")}.txt`, {
        method: "POST", body: bytes,
      });
      const { artifact } = await up.json();
      await fetch(`${h.base}/api/knowledge/pages/${id}/artifacts`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ artifacts: [artifact] }),
      });
      return artifact;
    };
    const openArt = await mk("notes/open-page");
    const closedArt = await mk("notes/closed-page", { audience: "platform" });
    // publish the open page; leave the platform one unpublished
    const pub = await fetch(`${h.base}/api/knowledge/pages/notes/open-page/publish-public`, { method: "POST" });
    assert.equal(pub.status, 200);

    assert.equal((await fetch(`${h.base}/api/knowledge/public/artifacts/${openArt.sha256}`)).status, 200);
    // platform page never published → its artifact must not appear anonymously
    assert.equal((await fetch(`${h.base}/api/knowledge/public/artifacts/${closedArt.sha256}`)).status, 404);

    const proj = await (await fetch(`${h.base}/api/knowledge/public/pages/notes/open-page`)).json();
    assert.equal(proj.page.artifacts[0].sha256, openArt.sha256);
    // ACL internals still never reach the anonymous projection
    assert.equal(proj.page.audience, undefined);
    assert.equal(proj.page.sources, undefined);
  } finally {
    await h.close();
  }
});
