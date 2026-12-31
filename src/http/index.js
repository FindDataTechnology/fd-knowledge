// Knowledge wiki REST API (openspec: knowledge-wiki-okf).
//
// The UI writes as a human actor; verification is the only route that records
// a `human:` verification event and it requires an authenticated identity under
// forward_auth. Agents use the MCP tools instead (they cannot call verify).

import express from "express";
import * as knowledge from "../core/knowledge-store.js";
import { exportBundle, importBundle, MAX_ARCHIVE_BYTES } from "../core/knowledge-bundle-io.js";
import { lintBundle, formatReport } from "../core/knowledge-lint.js";
import { generateIndexMap } from "../core/knowledge-map.js";
import { runDigest, digestStatus } from "../core/knowledge-digest.js";
import { runAndRecord, latestAttestation, listComputations } from "../core/knowledge-attest.js";
import { knowledgeMetrics } from "../core/knowledge-metrics.js";
import { HOUSE_TYPES } from "../core/knowledge-okf.js";
import { assertFeedAllowed, assertCreateAllowed, getKnowledgePreset } from "../core/knowledge-preset.js";
import { registerArtifactRoutes } from "./artifact-routes.js";
import { registerFilePreviewRoutes } from "./file-preview-routes.js";

// 预设闸（memory-plugin-system）：写路径按当前预设校验。预设来源：请求头
// x-fd-knowledge-preset（宿主/网关注入）→ FD_KNOWLEDGE_PROFILE → agent-work。
// 存量可见性不受影响：这里只拦「新建」与「公开」，不改既有页。
function presetOf(req) {
  const raw = req?.headers?.["x-fd-knowledge-preset"] ?? process.env.FD_KNOWLEDGE_PROFILE;
  const v = String(raw ?? "").trim();
  // Undeclared = no preset gate. Backward compatibility is the contract: a
  // deployment that never opted into a preset must behave exactly as before
  // this gate existed (existing tests and the public-publish flow rely on it).
  return v || null;
}

// 同一条路由可能被 preset_forbidden 拒绝：统一 403 + 结构化原因，让调用方
// 看见「哪个预设、白名单是什么」，而不是一句 400。
function presetRefusal(err) {
  return err && typeof err === "object" && err.error === "preset_forbidden" ? err : null;
}

// Identity contract (us-mkf-subject-isolation): `human:local` was a universal
// local super-identity — when AUTH_MODE !== forward_auth every write was
// attributed to it, so no role boundary existed on a developer machine.
// Under forward_auth the gateway supplies req.user / req.ssoUser. On a local
// machine the operator MUST declare an explicit identity via
// FD_KNOWLEDGE_LOCAL_ACTOR (e.g. `human:alice@example.com`); otherwise writes
// are 401 and no page lands. Tests and embedders can also pass `humanActor`
// explicitly to registerKnowledgeRoutes / createKnowledgeApp.
function defaultHumanActor(req) {
  const email = req.user?.email || req.ssoUser?.email || null;
  if (email) return `human:${email}`;
  if (process.env.AUTH_MODE === "forward_auth") return null;
  const local = String(process.env.FD_KNOWLEDGE_LOCAL_ACTOR || "").trim();
  return local || null;
}

// Ownership boundary for personal pages (us-mkf-subject-isolation.A2).
// Legacy local / sync pages carry `human:local`, `human:unknown` or `process:*`
// and stay readable in single-user mode; a page authored by a forwarded
// `human:<email>` subject is private to that subject on the REST face.
function personalOwner(concept) {
  const by = concept?.frontmatter?.generated?.by;
  return typeof by === "string" && /^human:[^:@\s]+@[^:@\s]+$/.test(by) ? by : null;
}

function canRead(req, res, concept, actorOf) {
  const owner = personalOwner(concept);
  if (!owner) return true;
  if (owner === actorOf(req)) return true;
  res.status(403).json({ error: "subject_isolation", code: "subject_isolation" });
  return false;
}

function requireActor(req, res, actorOf) {
  const actor = actorOf(req);
  if (!actor) {
    res.status(401).json({
      error: "identity required",
      code: "unauthenticated",
      hint: "set AUTH_MODE=forward_auth or FD_KNOWLEDGE_LOCAL_ACTOR before writing",
    });
    return null;
  }
  return actor;
}

// Shared reads/publish are group-scoped (knowledge-sharing-acl). Always pass an
// array so the REST surface is fail-closed; internal callers omit it.
function defaultCallerGroups(req) {
  return Array.isArray(req.user?.groups) ? req.user.groups : [];
}

function conceptView(concept) {
  if (!concept) return null;
  const { body, frontmatter, ...rest } = concept;
  return { ...rest, frontmatter, body };
}

export function registerKnowledgeRoutes({ app, humanActor = defaultHumanActor, callerGroups = defaultCallerGroups }) {
  const humanActorOf = humanActor;
  registerFilePreviewRoutes({ app });
  // Register the more specific /pages/:id/artifacts routes before the generic
  // /pages/:id(*) routes; Express 4 otherwise lets :id(*) swallow the suffix.
  registerArtifactRoutes({ app, humanActor, callerGroups });
  app.get("/api/knowledge/export", (_req, res) => {
    try {
      const archive = exportBundle(knowledge.knowledgeDir());
      res.setHeader("Content-Type", "application/gzip");
      res.setHeader("Content-Disposition", 'attachment; filename="knowledge-bundle.tar.gz"');
      res.send(archive);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post(
    "/api/knowledge/import",
    express.raw({ type: "application/gzip", limit: MAX_ARCHIVE_BYTES }),
    (req, res) => {
      try {
        const archive = Buffer.isBuffer(req.body) ? req.body : null;
        if (!archive) return res.status(400).json({ error: "application/gzip body required" });
        const mode = req.query?.mode === "overwrite" ? "overwrite" : "skip";
        const report = importBundle(archive, { bundleDir: knowledge.knowledgeDir(), mode });
        if (report.ok) {
          knowledge.rebuildIndex();
          generateIndexMap(knowledge.knowledgeDir());
        }
        res.status(report.ok ? 200 : 409).json(report);
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    },
  );

  app.get("/api/knowledge/types", (_req, res) => {
    // HOUSE_TYPES is a Set: JSON.stringify(Set) is `{}`, which left the create form
    // with only its Note fallback (2026-12-01 验收实撞: /api/knowledge/types → {"types":{}}).
    res.json({ types: [...HOUSE_TYPES] });
  });

  // Human search reads the same concept hits the library MCP hands to agents.
  // searchConcepts scopes shared pages by groups; own-bundle hits are filtered
  // through getConcept again so an out-of-audience page is absent, not merely
  // hidden in the UI. Trust/stale/superseded stay as hints on the hit. Stale
  // pages are excluded by default; `includeStale=true` returns them marked
  // (`stale: true`) for the reviewer who wants to see what is overdue.
  app.get("/api/knowledge/search", (req, res) => {
    const q = String(req.query?.q ?? "").trim();
    if (!q) return res.json({ query: q, hits: [] });
    const groups = callerGroups(req);
    const limit = Math.max(1, Math.min(20, Number(req.query?.limit) || 10));
    const includeStale = String(req.query?.includeStale ?? "") === "true";
    try {
      const { hits, excludedStale } = knowledge.searchConceptsWithDiagnostics(q, { limit, groups, includeStale });
      res.json({
        query: q,
        hits: hits
          .map((hit) => knowledge.getConcept(hit.id, { groups }))
          .filter((concept) => concept && (!personalOwner(concept) || personalOwner(concept) === humanActorOf(req))),
        // A stale page is never returned as a current answer. Say so explicitly
        // instead of silently dropping it — us-mkf-governance-live.A2.
        excludedStale,
        staleNotice: excludedStale.length
          ? `Excluded ${excludedStale.length} stale page(s); they are past stale_after and not current answers.`
          : null,
      });
    } catch (err) {
      if (err.message === "knowledge_index_not_ready") {
        return res.status(503).json({ error: err.message, indexReady: false });
      }
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/pages", (req, res) => {
    const actor = humanActorOf(req);
    res.json({
      pages: knowledge.listAllConcepts({ includeBody: false, groups: callerGroups(req) })
        .filter((p) => !personalOwner(p) || personalOwner(p) === actor),
    });
  });

  // Freshness review (openspec: knowledge-freshness-review 1.1). Stale pages,
  // most overdue first, so a human reviewer can pick what to verify next.
  app.get("/api/knowledge/stale", (req, res) => {
    try {
      const limit = Math.max(1, Math.min(200, Number(req.query?.limit) || 50));
      const stale = knowledge.listStaleConcepts({ limit });
      res.json({ stale });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bulk authoring (openspec: knowledge-authoring-ops). Per-item report, HTTP
  // 200 even when some items fail: a partial success is a real outcome, and the
  // caller retries the failed ids from `results`.
  app.post("/api/knowledge/bulk", (req, res) => {
    const { ids, action, status, superseded_by: supersededBy, tags } = req.body || {};
    const by = action === "review" ? requireActor(req, res, humanActorOf) : (humanActorOf(req) || "process:bulk");
    if (action === "review" && !by) return;
    try {
      const report = knowledge.bulkConcepts({
        ids,
        action,
        status,
        supersededBy,
        tags,
        by,
      });
      res.json(report);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/metrics", (_req, res) => {
    try {
      res.json(knowledgeMetrics());
    } catch (err) {
      res.status(500).json({ error: err.message, degraded: true });
    }
  });

  app.get("/api/knowledge/pages/:id(*)/compute", (req, res) => {
    const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
    if (!page) return res.status(404).json({ error: "Not found" });
    res.json({ latest: latestAttestation(page.id) });
  });

  app.get("/api/knowledge/pages/:id(*)", (req, res) => {
    const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
    if (!page) return res.status(404).json({ error: "Not found" });
    if (!canRead(req, res, page, humanActorOf)) return;
    res.json({ page: conceptView(page) });
  });

  // ── Public read-only publication (openspec: knowledge-publication) ────────
  // Anonymous: auth.js exempts this prefix. Reads ONLY the explicit public
  // snapshot, never the owner's bundle or the team shared copy. On a hosted
  // deployment the gateway answers these before proxying (gateway/index.js).
  const PUBLIC_CACHE = "public, max-age=60";
  app.get("/api/knowledge/public/health", (_req, res) => {
    res.setHeader("Cache-Control", PUBLIC_CACHE);
    res.json({
      ok: true,
      enabled: knowledge.publicationEnabled(),
      published: knowledge.listPublicProjections().length,
    });
  });
  app.get("/api/knowledge/public/pages", (_req, res) => {
    res.setHeader("Cache-Control", PUBLIC_CACHE);
    res.json({ pages: knowledge.listPublicProjections() });
  });
  app.get("/api/knowledge/public/pages/:id(*)", (req, res) => {
    const page = knowledge.getPublicProjection(req.params.id);
    if (!page) return res.status(404).json({ error: "Not found" });
    res.setHeader("Cache-Control", PUBLIC_CACHE);
    res.json({ page });
  });

  // Explicit publish/unpublish. Registered before the generic :id routes so
  // `publish-public` is not swallowed as a concept id.
  app.post("/api/knowledge/pages/:id(*)/publish-public", (req, res) => {
    try {
      // 预设闸：只有 allowPublic 的预设可公开投影；未声明预设时不拦。
      const pubPreset = presetOf(req);
      if (pubPreset && !getKnowledgePreset(pubPreset).allowPublic) {
        return res.status(403).json({
          error: "preset_forbidden", preset: pubPreset, operation: "knowledge_publish_public",
          reason: `public visibility not allowed in preset '${pubPreset}'`,
        });
      }
      res.json({ page: knowledge.publishPublicConcept(req.params.id, { groups: callerGroups(req) }) });
    } catch (err) {
      if (presetRefusal(err)) return res.status(403).json(err);
      const status = err.message === "publish_not_authorized" ? 403 : 400;
      res.status(status).json({ error: err.message });
    }
  });
  app.delete("/api/knowledge/pages/:id(*)/publish-public", (req, res) => {
    const groups = req.user?.groups || [];
    // Authors may withdraw their own page; platform admins may withdraw any.
    // Withdrawing is strictly less exposing than publishing, so ownership is
    // enough (no audience check).
    const own = knowledge.getConcept(req.params.id);
    if (!groups.includes("platform") && (!own || own.scope !== "own")) {
      return res.status(403).json({ error: "owner or platform admin required" });
    }
    try {
      const removed = knowledge.unpublishPublicConcept(req.params.id);
      if (!removed) return res.status(404).json({ error: "Not found" });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Citations & Review Queue (openspec: knowledge-usage-evidence 5.2/5.5) ─────
  app.post("/api/knowledge/citations/declare", (req, res) => {
    try {
      const { conceptIds, ref } = req.body || {};
      if (!Array.isArray(conceptIds) || !conceptIds.length) {
        return res.status(400).json({ error: "conceptIds array required" });
      }
      const count = knowledge.declareCitations(conceptIds, { ref });
      res.json({ declared: count });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/review/queue", (req, res) => {
    try {
      const { since, limit } = req.query || {};
      const proposals = knowledge.proposeReviewQueue({
        since: since ? String(since) : undefined,
        limit: Math.max(1, Math.min(200, Number(limit) || 50)),
      });
      res.json({ proposals });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/review/accept/:id(*)", (req, res) => {
    const actor = requireActor(req, res, humanActorOf);
    if (!actor) return;
    try {
      const verified = knowledge.acceptReviewProposal(req.params.id, actor);
      res.json({ page: conceptView(verified) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/review/ignore/:id(*)", (req, res) => {
    try {
      const { reason } = req.body || {};
      const result = knowledge.ignoreReviewProposal(req.params.id, { reason });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Knowledge Feeds (openspec: knowledge-feed 6.2) ──────────────────────────
  // Owner-scoped management (only bundle owner can manage). Local single-user
  // mode (AUTH_MODE !== forward_auth) uses the same "local" scope as defaultHumanActor.
  function feedOwnerEmail(req) {
    const actor = humanActorOf(req);
    return actor ? String(actor).replace(/^human:/, "") : null;
  }

  function requireFeedOwner(req, res, feed) {
    const email = feedOwnerEmail(req);
    if (!email) return res.status(401).json({ error: "authentication required" });
    if (feed.ownerScope !== email && !req.user?.groups?.includes("platform")) {
      return res.status(403).json({ error: "only feed owner can manage" });
    }
    return null;
  }

  // Read routes require a caller-owned feed; never fall back to the full index.
  function requireReadableFeedId(req, res) {
    const raw = req.query?.feedId;
    if (!raw) {
      res.status(400).json({ error: "feedId is required" });
      return null;
    }
    const feed = knowledge.getFeed(String(raw));
    if (!feed) {
      res.status(404).json({ error: "Feed not found" });
      return null;
    }
    if (requireFeedOwner(req, res, feed)) return null;
    return String(raw);
  }

  app.post("/api/knowledge/feeds", (req, res) => {
    try {
      const { id, label, slice, expiresAt } = req.body || {};
      const email = feedOwnerEmail(req) || "local";
      if (!id || !label || !slice) {
        return res.status(400).json({ error: "id, label, slice required" });
      }
      // 预设闸：episodic-trace / vector-only 关闭 Feed（只拦新建）。
      const feedPreset = presetOf(req);
      const refusal = feedPreset ? assertFeedAllowed(feedPreset) : null;
      if (refusal) return res.status(403).json(refusal);
      const feed = knowledge.createFeed({ id, ownerScope: email, label, slice, expiresAt });
      res.status(201).json({ feed });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/feeds", (req, res) => {
    const email = feedOwnerEmail(req);
    const feeds = knowledge.listFeeds({ ownerScope: email || undefined });
    res.json({ feeds });
  });

  app.get("/api/knowledge/feeds/:id(*)", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      res.json({ feed });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put("/api/knowledge/feeds/:id(*)", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      const updated = knowledge.updateFeed(req.params.id, req.body || {});
      res.json({ feed: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/feeds/:id(*)/rotate", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      const result = knowledge.rotateFeed(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/feeds/:id(*)/disable", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      knowledge.disableFeed(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/feeds/:id(*)/enable", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      knowledge.enableFeed(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/feeds/:id(*)", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      knowledge.deleteFeed(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Read path with feed enforcement
  app.get("/api/knowledge/feed/search", (req, res) => {
    try {
      const q = String(req.query?.q ?? "").trim();
      if (!q) return res.json({ query: q, hits: [] });
      const { limit } = req.query || {};
      const feedId = requireReadableFeedId(req, res);
      if (!feedId) return;
      const result = knowledge.searchConceptsWithFeed(q, {
        limit: Math.max(1, Math.min(20, Number(limit) || 10)),
        groups: callerGroups(req),
        feedId,
      });
      res.json({ query: q, ...result });
    } catch (err) {
      if (err.message === "knowledge_index_not_ready") {
        return res.status(503).json({ error: err.message, indexReady: false });
      }
      if (err.code === "FEED_NOT_FOUND") return res.status(404).json({ error: "Feed not found" });
      if (err.code === "FEED_DISABLED") return res.status(403).json({ error: "Feed disabled" });
      if (err.code === "FEED_EXPIRED") return res.status(403).json({ error: "Feed expired" });
      if (err.code === "SLICE_VIOLATION") return res.status(403).json({ error: "Query exceeds feed slice", rejected: err.rejected });
      if (err.code === "FEED_VIOLATION") return res.status(403).json({ error: "Concept not in feed slice", conceptId: err.conceptId });
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/feed/pages/:id(*)", (req, res) => {
    try {
      const feedId = requireReadableFeedId(req, res);
      if (!feedId) return;
      const result = knowledge.getConceptWithFeed(req.params.id, { feedId });
      if (!result?.concept) return res.status(404).json({ error: "Not found" });
      res.json({ page: conceptView(result.concept), feed: result.feed, replaced: result.replaced });
    } catch (err) {
      if (err.code === "FEED_NOT_FOUND") return res.status(404).json({ error: "Feed not found" });
      if (err.code === "FEED_DISABLED") return res.status(403).json({ error: "Feed disabled" });
      if (err.code === "FEED_EXPIRED") return res.status(403).json({ error: "Feed expired" });
      if (err.code === "FEED_VIOLATION") return res.status(403).json({ error: "Concept not in feed slice", conceptId: err.conceptId });
      res.status(500).json({ error: err.message });
    }
  });

  // Memory knowledge promotion (openspec: memory-knowledge-promotion 1.1).
  // Yongyi nominates a memory page; the store writes a draft with provenance
  // and enqueues it in the existing review queue. Same promoted_from is
  // idempotent: the existing candidate id comes back with duplicate: true.
  app.post("/api/knowledge/promote", (req, res) => {
    try {
      const by = requireActor(req, res, humanActorOf);
      if (!by) return;
      const result = knowledge.promoteConcept({ ...(req.body || {}), by });
      res.status(result.duplicate ? 200 : 201).json({
        id: result.page.id,
        duplicate: result.duplicate,
        page: conceptView(result.page),
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages", (req, res) => {
    try {
      const actor = requireActor(req, res, humanActorOf);
      if (!actor) return;
      const { id, type, title, description, body, space, status, audience, visibility } = req.body || {};
      if (!title || String(title).trim() === "") {
        return res.status(400).json({ error: "title is required" });
      }
      // 预设闸：类型白名单 / 公开可见性（存量不受影响，只拦新写入）。
      const preset = presetOf(req);
      const refusal = preset ? assertCreateAllowed(preset, {type: type || "Note", visibility}) : null;
      if (refusal) return res.status(403).json(refusal);
      const created = knowledge.createConcept({
        id: id || undefined,
        type: type || "Note",
        title,
        description,
        body: body || "",
        by: actor,
        space: space || "notes",
        audience,
      });
      if (status && status !== "draft") {
        return res.json({ page: conceptView(knowledge.updateConceptFrontmatter(created.id, { status })) });
      }
      res.status(201).json({ page: conceptView(created) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put("/api/knowledge/pages/:id(*)", (req, res) => {
    try {
      const existing = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
      if (!existing) return res.status(404).json({ error: "Not found" });
      const actor = requireActor(req, res, humanActorOf);
      if (!actor) return;
      if (!canRead(req, res, existing, () => actor)) return;
      const { type, title, description, body, status, stale_after, superseded_by, audience, tags, computation, runtime } = req.body || {};
      const frontmatter = { ...existing.frontmatter };
      if (type !== undefined) frontmatter.type = type;
      if (title !== undefined) frontmatter.title = title;
      if (description !== undefined) frontmatter.description = description;
      if (status !== undefined) frontmatter.status = status;
      if (tags !== undefined) {
        frontmatter.tags = Array.isArray(tags)
          ? tags.map((t) => String(t).trim()).filter(Boolean)
          : [];
      }
      if (computation !== undefined) {
        if (typeof computation === "string" && computation.trim()) frontmatter.computation = computation.trim();
        else delete frontmatter.computation;
      }
      if (runtime !== undefined) {
        if (typeof runtime === "string" && runtime.trim()) frontmatter.runtime = runtime.trim();
        else delete frontmatter.runtime;
      }
      if (audience !== undefined) {
        if (typeof audience === "string" && audience.trim()) frontmatter.audience = audience.trim();
        else delete frontmatter.audience;
      }
      if (stale_after !== undefined) {
        if (stale_after) frontmatter.stale_after = stale_after;
        else delete frontmatter.stale_after;
      }
      if (superseded_by !== undefined) {
        if (superseded_by) frontmatter.superseded_by = superseded_by;
        else delete frontmatter.superseded_by;
      }
      frontmatter.generated = { by: actor, at: new Date().toISOString() };
      const updated = knowledge.writeConcept({
        id: existing.id,
        frontmatter,
        body: body !== undefined ? body : existing.body,
      });
      res.json({ page: conceptView(updated) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/pages/:id(*)/publish", (req, res) => {
    const groups = req.user?.groups || [];
    if (!groups.includes("platform")) return res.status(403).json({ error: "platform admin required" });
    try {
      const removed = knowledge.unpublishConcept(req.params.id);
      if (!removed) return res.status(404).json({ error: "Not found" });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/pages/:id(*)", (req, res) => {
    const removed = knowledge.deleteConcept(req.params.id);
    if (!removed) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true });
  });

  app.post("/api/knowledge/pages/:id(*)/verify", (req, res) => {
    const actor = requireActor(req, res, humanActorOf);
    if (!actor) return;
    try {
      const verified = knowledge.verifyConcept(req.params.id, actor);
      res.json({ page: conceptView(verified) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages/:id(*)/publish", (req, res) => {
    try {
      const actor = requireActor(req, res, humanActorOf);
      if (!actor) return;
      const by = actor;
      res.json({ page: knowledge.publishConcept(req.params.id, { by, groups: callerGroups(req) }) });
    } catch (err) {
      const status = err.message === "publish_not_authorized" ? 403 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages/:id(*)/rename", (req, res) => {
    try {
      const { to, keepStub } = req.body || {};
      if (!to) return res.status(400).json({ error: "to is required" });
      const renamed = knowledge.renameConcept(req.params.id, String(to), { keepStub: Boolean(keepStub) });
      res.json({ page: conceptView(renamed) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/map", (_req, res) => {
    try {
      res.json(generateIndexMap(knowledge.knowledgeDir()));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages/:id(*)/links", (req, res) => {
    try {
      const { to, remove } = req.body || {};
      if (!to) return res.status(400).json({ error: "to is required" });
      const linked = knowledge.addLink(req.params.id, String(to), { remove: Boolean(remove) });
      res.json({ page: conceptView(linked) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/health", (_req, res) => {
    try {
      const result = lintBundle(knowledge.knowledgeDir());
      res.json({ ...result, ...knowledge.indexStatus(), report: formatReport(result) });
    } catch (err) {
      res.status(500).json({ error: err.message, degraded: true });
    }
  });

  app.get("/api/knowledge/computations", (_req, res) => {
    res.json({ computations: listComputations() });
  });

  app.post("/api/knowledge/pages/:id(*)/compute", async (req, res) => {
    try {
      const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
      if (!page) return res.status(404).json({ error: "Not found" });
      const result = await runAndRecord(page, req.body?.inputs || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/graph", (_req, res) => {
    const port = knowledge.getStoragePort();
    const nodes = port.listKnowledgePageRows().map((p) => ({
      id: p.id,
      title: p.title || p.id,
      type: p.type,
      trust: p.trust,
      status: p.status,
    }));
    const edges = port.listKnowledgeLinks().filter((e) => e.resolved).map((e) => ({ from: e.fromId, to: e.toId }));
    res.json({ nodes, edges });
  });

  app.get("/api/knowledge/digest", (_req, res) => {
    const port = knowledge.getStoragePort();
    res.json({ status: digestStatus(), recent: port.listKnowledgeDigests(10) });
  });

  app.post("/api/knowledge/digest/run", async (_req, res) => {
    const result = await runDigest();
    res.json(result);
  });

  app.post("/api/knowledge/reindex", (_req, res) => {
    try {
      res.json(knowledge.rebuildIndex());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}