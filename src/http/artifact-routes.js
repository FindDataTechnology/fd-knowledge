// ── Artifact routes (内容产物附件：存、取、挂页) ─────────────────────────────
//
// 三面：
//   POST /api/knowledge/artifacts           上传（体=字节，?name= 文件名）→ 引用
//   GET  /api/knowledge/artifacts/:sha256   按引用拉取（重算校验和；ACL 继承页面）
//   POST /api/knowledge/pages/:id/artifacts 把引用挂到页面 frontmatter.artifacts
//
// 可见性：一个 sha 只有在「调用者能读的某个页面引用了它」时才可下载——
// GET 时遍历可见页面（own+team，组门与 getConcept 同一把尺），匿名面只认
// open 页面的引用。存储位于 knowledgeDir() 的兄弟目录 artifacts/，与
// knowledge.db 同层级（同一 data root）。

import express from "express";
import path from "node:path";
import * as knowledge from "../core/knowledge-store.js";
import { storeArtifact, readArtifact, artifactRefsOf, artifactMaxBytes } from "../core/knowledge-artifacts.js";

function artifactsDataDir() {
  return path.dirname(knowledge.knowledgeDir());
}

// 可见页面的附件索引：id → refs。own 面 + shared 面都用 core 的 ACL 读口。
function visibleArtifactRefs({ groups }) {
  const out = new Map();
  for (const page of knowledge.listConcepts({ groups })) {
    const full = knowledge.getConcept(page.id, { groups });
    for (const ref of artifactRefsOf(full?.frontmatter)) {
      if (!out.has(ref.sha256)) out.set(ref.sha256, ref);
    }
  }
  for (const page of knowledge.listSharedConcepts({ groups, includeBody: false })) {
    for (const ref of artifactRefsOf(page.frontmatter)) {
      if (!out.has(ref.sha256)) out.set(ref.sha256, ref);
    }
  }
  return out;
}

function anonymousArtifactRefs() {
  const out = new Map();
  for (const page of knowledge.listPublicProjections()) {
    for (const ref of artifactRefsOf(page)) {
      if (!out.has(ref.sha256)) out.set(ref.sha256, ref);
    }
  }
  return out;
}

// 单段 byte range（视频播放器，尤其 Safari，需要 206 + Accept-Ranges 才能拖动进度条）。
function parseByteRange(header, total) {
  if (typeof header !== "string") return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return { invalid: true };
  let start;
  let end;
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? total - 1 : Number(m[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) return { invalid: true };
    end = Math.min(end, total - 1);
  }
  return { start, end };
}

function sendArtifactBytes(req, res, ref, bytes, { cacheControl } = {}) {
  res.setHeader("Content-Type", ref.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(ref.name)}`);
  res.setHeader("Accept-Ranges", "bytes");
  if (cacheControl) res.setHeader("Cache-Control", cacheControl);
  const range = parseByteRange(req.headers?.range, bytes.length);
  if (range?.invalid) {
    res.status(416);
    res.setHeader("Content-Range", `bytes */${bytes.length}`);
    res.end();
    return;
  }
  if (range) {
    const chunk = bytes.subarray(range.start, range.end + 1);
    res.status(206);
    res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${bytes.length}`);
    res.setHeader("Content-Length", String(chunk.length));
    res.end(chunk);
    return;
  }
  res.send(bytes);
}

export function registerArtifactRoutes({ app, humanActor, callerGroups }) {
  app.post(
    "/api/knowledge/artifacts",
    // type() must return true for ANY content-type (including absent): bytes are opaque here.
    express.raw({ type: () => true, limit: artifactMaxBytes() }),
    (req, res) => {
      try {
        const name = typeof req.query?.name === "string" ? req.query.name : "";
        if (!name) return res.status(400).json({ error: "?name=<filename> required" });
        const bytes = Buffer.isBuffer(req.body) ? req.body : null;
        const result = storeArtifact({ dataDir: artifactsDataDir(), name, bytes });
        if (!result.ok) return res.status(result.code === "artifact_too_large" ? 413 : 400).json(result);
        res.status(201).json({ artifact: result.ref });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    },
  );

  // 匿名面：只列/取 open 页面引用的产物（网关匿名前缀同 /public/*）。
  app.get("/api/knowledge/public/artifacts/:sha256", (req, res) => {
    const refs = anonymousArtifactRefs();
    const ref = refs.get(req.params.sha256);
    if (!ref) return res.status(404).json({ error: "Not found" });
    const result = readArtifact({ dataDir: artifactsDataDir(), sha256: req.params.sha256 });
    if (!result.ok) return res.status(result.code === "artifact_corrupt" ? 409 : 404).json(result);
    sendArtifactBytes(req, res, ref, result.bytes, { cacheControl: "public, max-age=60" });
  });

  app.get("/api/knowledge/artifacts/:sha256", (req, res) => {
    const refs = visibleArtifactRefs({ groups: callerGroups(req) });
    const ref = refs.get(req.params.sha256);
    if (!ref) return res.status(404).json({ error: "Not found" });
    const result = readArtifact({ dataDir: artifactsDataDir(), sha256: req.params.sha256 });
    if (!result.ok) return res.status(result.code === "artifact_corrupt" ? 409 : 404).json(result);
    sendArtifactBytes(req, res, ref, result.bytes);
  });

  app.get("/api/knowledge/pages/:id(*)/artifacts", (req, res) => {
    const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
    if (!page) return res.status(404).json({ error: "Not found" });
    res.json({ artifacts: artifactRefsOf(page.frontmatter) });
  });

  app.post("/api/knowledge/pages/:id(*)/artifacts", (req, res) => {
    try {
      const actor = humanActor(req);
      if (!actor) return res.status(401).json({ error: "identity required" });
      const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
      if (!page || page.scope !== "own") return res.status(404).json({ error: "Not found" });
      const incoming = artifactRefsOf({ artifacts: req.body?.artifacts });
      if (!incoming.length) return res.status(400).json({ error: "artifacts[] with sha256 required" });
      const existing = artifactRefsOf(page.frontmatter);
      const bySha = new Map(existing.map((a) => [a.sha256, a]));
      for (const a of incoming) bySha.set(a.sha256, a);
      const frontmatter = { ...page.frontmatter, artifacts: [...bySha.values()] };
      const updated = knowledge.writeConcept({ id: page.id, frontmatter, body: page.body });
      res.json({ page: { id: updated.id, artifacts: artifactRefsOf(updated.frontmatter) } });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/pages/:id(*)/artifacts/:sha256", (req, res) => {
    try {
      const actor = humanActor(req);
      if (!actor) return res.status(401).json({ error: "identity required" });
      const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
      if (!page || page.scope !== "own") return res.status(404).json({ error: "Not found" });
      const existing = artifactRefsOf(page.frontmatter);
      const remaining = existing.filter((a) => a.sha256 !== req.params.sha256);
      const frontmatter = { ...page.frontmatter };
      if (remaining.length) frontmatter.artifacts = remaining;
      else delete frontmatter.artifacts;
      const updated = knowledge.writeConcept({ id: page.id, frontmatter, body: page.body });
      res.json({ page: { id: updated.id, artifacts: artifactRefsOf(updated.frontmatter) } });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
