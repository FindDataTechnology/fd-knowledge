import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKnowledgeApp } from "../src/http/server.js";
import { configureKnowledge } from "../src/core/knowledge-store.js";
import { setPublicDir } from "../src/core/knowledge-publication.js";
import { createNodeSqlitePort } from "../src/ports/index.js";
import {
  resolvePreviewPlan,
  filePreviewAbilityDescriptor,
  FILE_PREVIEW_ABILITY_SCHEMA,
  FILE_PREVIEW_PLAN_SCHEMA,
} from "../src/core/file-preview-ability.js";

async function boot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-preview-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    sharedDir: null,
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  setPublicDir(null);
  const app = createKnowledgeApp();
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("file-preview plan: video/image/audio/pdf and extension fallback", () => {
  const video = resolvePreviewPlan({ name: "EP02-平台片.mp4", mime: "video/mp4" });
  assert.equal(video.schema, FILE_PREVIEW_PLAN_SCHEMA);
  assert.equal(video.kind, "video");
  assert.equal(video.renderer, "video");
  assert.equal(video.requiresRange, true);

  const image = resolvePreviewPlan({ name: "封面-9x16.png", mime: "image/png" });
  assert.equal(image.kind, "image");
  assert.equal(image.renderer, "img");

  const audio = resolvePreviewPlan({ name: "voice.wav" });
  assert.equal(audio.kind, "audio");
  assert.equal(audio.requiresRange, true);

  const pdf = resolvePreviewPlan({ name: "brief.pdf", mime: "application/pdf" });
  assert.equal(pdf.kind, "pdf");
  assert.equal(pdf.renderer, "pdf");
});

test("file-preview plan: generic text/plain never becomes executable HTML", () => {
  const storedHtml = resolvePreviewPlan({ name: "page.html", mime: "text/plain" });
  assert.equal(storedHtml.kind, "text");
  assert.equal(storedHtml.sandboxed, false);

  const rawHtml = resolvePreviewPlan({ name: "page.html" });
  assert.equal(rawHtml.kind, "html");
  assert.equal(rawHtml.sandboxed, true);

  const docx = resolvePreviewPlan({ name: "contract.docx" });
  assert.equal(docx.kind, "docx");
  assert.equal(docx.sandboxed, true);
});

test("file-preview plan: unknown and missing inputs degrade to download", () => {
  const unknown = resolvePreviewPlan({ name: "archive.zip", mime: "application/zip" });
  assert.equal(unknown.kind, "none");
  assert.equal(unknown.renderer, "download");
  const empty = resolvePreviewPlan({});
  assert.equal(empty.kind, "none");
});

test("HTTP: file-preview ability descriptor and plan routes", async () => {
  const h = await boot();
  try {
    const d = await fetch(`${h.base}/api/file-preview/ability`);
    assert.equal(d.status, 200);
    const descriptor = await d.json();
    assert.equal(descriptor.schema, FILE_PREVIEW_ABILITY_SCHEMA);
    assert.equal(descriptor.ability.id, "file-preview");
    assert.equal(descriptor.ability.version, "1.0.0");
    assert.ok(descriptor.kinds.includes("video"));
    assert.equal(descriptor.planSchema, FILE_PREVIEW_PLAN_SCHEMA);

    const p = await fetch(`${h.base}/api/file-preview/plan?name=${encodeURIComponent("EP02-平台片.mp4")}&mime=${encodeURIComponent("video/mp4")}`);
    assert.equal(p.status, 200);
    const body = await p.json();
    assert.equal(body.ok, true);
    assert.equal(body.plan.kind, "video");
    assert.equal(body.plan.schema, FILE_PREVIEW_PLAN_SCHEMA);

    const missing = await fetch(`${h.base}/api/file-preview/plan`);
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error, "file_preview_plan_input_required");
  } finally {
    await h.close();
  }
});

test("workbench preview gallery consumes ability plans instead of inline MIME prefixes", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const appJs = fs.readFileSync(path.join(here, "../src/http/workbench/app.js"), "utf8");
  assert.match(appJs, /renderArtifactPreviewGallery/);
  assert.match(appJs, /state\.previewPlans/);
  assert.doesNotMatch(appJs, /startsWith\("video\/"\)/);
  assert.doesNotMatch(appJs, /startsWith\("image\/"\)/);
  const descriptor = filePreviewAbilityDescriptor();
  assert.equal(descriptor.provider.endpoints.plan, "/api/file-preview/plan");
});
