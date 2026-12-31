// ── Knowledge bundle store (openspec: knowledge-wiki-okf) ───────────────────
//
// Markdown files under PLATFORM_DATA_DIR/knowledge/ are the source of truth.
// SQLite is a rebuildable index: every mutation rewrites the file atomically,
// then rebuilds the index from the files. Writes are synchronous, so a single
// process cannot interleave a partial write with a rebuild.
//
// Degrade-open: if the directory is unreadable the read paths return empty and
// the write path throws a specific error the caller can surface — the rest of
// the platform keeps running.
//
// Storage is accessed via a port (knowledge-ports.js). The default is the
// better-sqlite3 implementation; callers can inject a different implementation
// (e.g., Node's built-in node:sqlite) for testing or zero-dep deployments.

import fs from "node:fs";
import path from "node:path";
import {
  splitFrontmatter,
  dumpPage,
  conceptIdFromRel,
  relFromConceptId,
  isReservedRel,
  isValidType,
  resolveLink,
  extractLinks,
  conceptMeta,
  trustTier,
  statusOf,
  isStale,
  staleAfter,
  supersededBy,
  newConceptFrontmatter,
  HOUSE_TYPES,
} from "./knowledge-okf.js";
import { generateIndexMap } from "./knowledge-map.js";
import { lintConcept } from "./knowledge-lint.js";
import {
  publicProjection,
  writePublicProjection,
  removePublicProjection,
  listPublicProjections,
  getPublicProjection,
  publicationEnabled,
} from "./knowledge-publication.js";

export const KNOWLEDGE_TYPES = [...HOUSE_TYPES];

// Storage port — injected by the host. The core never opens a database itself.
let storagePort = null;

export function setStoragePort(port) {
  storagePort = port;
}

export function getStoragePort() {
  if (!storagePort) {
    throw new Error("knowledge storage port not set; call setStoragePort() or configureKnowledge({ storagePort })");
  }
  return storagePort;
}

// Data roots are injected by the caller, never read from the environment
// (knowledge-product-extraction: 数据根由调用方注入).
let configuredKnowledgeDir = path.resolve("knowledge");
let configuredSharedDir = null;
let configuredDefaultAudience = null;
// Hosts that resolve roots from per-request/per-cell state install a resolver.
let configResolver = null;

export function setKnowledgeConfigResolver(fn) {
  configResolver = fn;
}

function resolved(key, fallback) {
  const value = configResolver?.()[key];
  return value === undefined ? fallback : value;
}

export function configureKnowledge(options = {}) {
  if (options.storagePort !== undefined) setStoragePort(options.storagePort);
  if (options.knowledgeDir !== undefined) configuredKnowledgeDir = path.resolve(options.knowledgeDir);
  if (options.sharedDir !== undefined) configuredSharedDir = options.sharedDir ? path.resolve(options.sharedDir) : null;
  if (options.defaultAudience !== undefined) configuredDefaultAudience = options.defaultAudience || null;
  // A reconfigured store starts unknown; the boot path calls ensureIndexReady().
  indexReady = false;
}

// ── Boot readiness ──────────────────────────────────────────────────────────
//
// Markdown is the source of truth and SQLite is a rebuildable index. A fresh
// process (new deployment, new data dir, cleared index) starts with an empty
// index while every file is readable — the surfaces must not read that as
// "no matches". ensureIndexReady() is the one idempotent boot check.
let indexReady = false;

export function isIndexReady() {
  return indexReady;
}

// The index is current only when it mirrors every file's derived content, not
// just the file count: a same-count edit leaves stale snippets, and a deleted
// file's rows survive a count-only check.
function bundleMatchesIndex() {
  let rows;
  try {
    rows = getStoragePort().listKnowledgePageRows();
  } catch {
    return false;
  }
  const expected = [];
  for (const rel of walkMarkdown(knowledgeDir())) {
    try {
      const page = readRel(rel);
      if (!isValidType(page.frontmatter)) continue;
      expected.push(conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel }));
    } catch {
      return false;
    }
  }
  if (rows.length !== expected.length) return false;
  const byRel = new Map(rows.map((row) => [row.rel, row]));
  if (byRel.size !== rows.length) return false;
  for (const meta of expected) {
    const row = byRel.get(meta.rel);
    if (!row) return false;
    if (
      JSON.stringify([
        row.id, row.rel, row.type, row.title, row.description, row.status, row.trust,
        row.generated_by, row.generated_at, row.verified_by, row.verified_at, row.superseded_by, row.body,
      ]) !==
      JSON.stringify([
        meta.id, meta.rel, meta.type, meta.title, meta.description, meta.status, meta.trust,
        meta.generatedBy, meta.generatedAt, meta.verifiedBy, meta.verifiedAt, meta.supersededBy, meta.body,
      ])
    ) {
      return false;
    }
  }
  return true;
}

export function indexStatus() {
  let indexedConcepts = 0;
  try {
    indexedConcepts = getStoragePort().listKnowledgePageRows().length;
  } catch {
    // storage unavailable → not ready
  }
  let bundledConcepts = 0;
  try {
    bundledConcepts = listConcepts({ includeBody: false }).length;
  } catch {
    // unreadable bundle → not ready
  }
  return {
    indexedConcepts,
    bundledConcepts,
    indexReady,
    indexStale: !bundleMatchesIndex(),
  };
}

export function ensureIndexReady({ log = () => {} } = {}) {
  const before = indexStatus();
  if (!before.indexStale) {
    indexReady = true;
    log(`[knowledge] index ready (${before.indexedConcepts}/${before.bundledConcepts} concepts)`);
    return indexStatus();
  }
  const started = Date.now();
  try {
    const rebuilt = rebuildIndex();
    log(`[knowledge] index rebuilt (${rebuilt.pages} concepts in ${Date.now() - started}ms)`);
  } catch (err) {
    indexReady = false;
    log(`[knowledge] index rebuild failed; search will report not-ready: ${err.message}`);
  }
  return indexStatus();
}

export function assertIndexReady() {
  if (!indexReady) throw new Error("knowledge_index_not_ready");
}

// Starter bodies per house type. Structure only — the author edits or deletes it.
const TEMPLATES = {
  Decision: "## 背景\n\n## 选项\n\n## 结论\n",
  Howto: "## 目标\n\n## 步骤\n\n1. \n",
  Tutorial: "## 你将完成\n\n## 步骤\n\n1. \n",
  Reference: "## 字段/参数\n\n| 名称 | 说明 |\n|---|---|\n",
  Explanation: "## 背景\n\n## 为什么这样设计\n",
  Note: "",
  MOC: "- [ ] \n",
  Runbook: "## 适用场景\n\n## 步骤\n\n1. \n\n## 回滚\n",
  Index: "- [ ] \n",
  "Attested Computation": "## Computation\n\n见上方的运行结果。\n",
  Source: "",
};

const INDEX_FILE_SKIP = new Set([".git", "node_modules"]);

export function knowledgeDir() {
  return path.resolve(resolved("knowledgeDir", configuredKnowledgeDir));
}

function ensureDir() {
  fs.mkdirSync(knowledgeDir(), { recursive: true });
  return knowledgeDir();
}

// Walk the bundle. Reserved files (index.md/log.md) are not concepts; dot
// paths and node_modules are skipped per the spec's consumer rules.
function walkMarkdown(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || INDEX_FILE_SKIP.has(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkMarkdown(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      const rel = path.relative(base, abs).split(path.sep).join("/");
      if (!isReservedRel(rel)) out.push(rel);
    }
  }
  return out;
}

// Resolve a bundle-relative path inside `root`. Rejects absolute paths and any
// `..` segment, then realpaths the deepest existing ancestor so a symlinked
// directory cannot carry a read/write/delete outside the bundle.
function resolveInside(root, rel) {
  const raw = String(rel ?? "").replace(/\\/g, "/");
  if (!raw || raw.startsWith("/")) return null;
  if (raw.split("/").some((seg) => seg === "..")) return null;
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, raw);
  if (abs === rootAbs || !abs.startsWith(rootAbs + path.sep)) return null;
  let realRoot;
  try {
    realRoot = fs.realpathSync(rootAbs);
  } catch {
    return null;
  }
  let probe = abs;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) return null;
    probe = parent;
  }
  let realProbe;
  try {
    realProbe = fs.realpathSync(probe);
  } catch {
    return null;
  }
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) return null;
  return { abs, rel: path.relative(rootAbs, abs).split(path.sep).join("/") };
}

function readRel(rel) {
  const resolved = resolveInside(knowledgeDir(), rel);
  if (!resolved) throw new Error("invalid concept path");
  const raw = fs.readFileSync(resolved.abs, "utf8");
  const page = splitFrontmatter(raw);
  return { rel, abs: resolved.abs, ...page };
}

export function listConcepts({ includeBody = true } = {}) {
  const rels = walkMarkdown(ensureDir());
  const out = [];
  for (const rel of rels) {
    try {
      const page = readRel(rel);
      if (!isValidType(page.frontmatter)) continue;
      const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
      if (!includeBody) delete meta.body;
      out.push({ ...meta, scope: "own", frontmatter: page.frontmatter });
    } catch {
      // one unreadable page never hides the rest
    }
  }
  return out;
}

export function getConcept(id, opts = {}) {
  if (!id) return null;
  const rel = relFromConceptId(id);
  try {
    const page = readRel(rel);
    if (!isValidType(page.frontmatter)) return null;
    const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
    return {
      ...meta,
      scope: "own",
      frontmatter: page.frontmatter,
      backlinks: getStoragePort().getKnowledgeBacklinks(meta.id),
    };
  } catch {
    return getSharedConcept(id, opts);
  }
}

// ── Shared bundle (openspec: knowledge-sharing) ─────────────────────────────
//
// Shared concepts are read by walking the configured directory, not indexed:
// the owner index stays authoritative and cannot collide with a team copy.
export function sharedDir() {
  return resolved("sharedDir", configuredSharedDir) || null;
}

export function sharingEnabled() {
  return Boolean(sharedDir());
}

// ── Audience ACL (openspec: knowledge-sharing-acl) ──────────────────────────
//
// `team` is the open audience: every authenticated caller may read/publish it,
// which is exactly v1 behavior for pages that declare no audience. `platform`
// is the platform admin group. Callers that pass no groups array are trusted
// internal callers (CLI, MCP child, tests) and keep v1 access; REST routes
// always pass req.user.groups so the external surface is fail-closed.
export const OPEN_AUDIENCE = "team";
export const ADMIN_GROUP = "platform";

export function defaultAudience() {
  return resolved("defaultAudience", configuredDefaultAudience) || OPEN_AUDIENCE;
}

export function audienceOf(frontmatter = {}) {
  const a = frontmatter?.audience;
  return typeof a === "string" && a.trim() ? a.trim() : defaultAudience();
}

export function audienceAllows(audience, groups) {
  if (!Array.isArray(groups)) return true;
  if (audience === OPEN_AUDIENCE) return true;
  return groups.includes(audience) || groups.includes(ADMIN_GROUP);
}

function walkShared(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkShared(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      const rel = path.relative(base, abs).split(path.sep).join("/");
      if (!isReservedRel(rel)) out.push(rel);
    }
  }
  return out;
}

export function listSharedConcepts({ includeBody = false, groups } = {}) {
  const root = sharedDir();
  if (!root) return [];
  const out = [];
  for (const rel of walkShared(root)) {
    try {
      const page = splitFrontmatter(fs.readFileSync(path.join(root, rel), "utf8"));
      if (!isValidType(page.frontmatter) || page.frontmatter.visibility !== "team") continue;
      if (!audienceAllows(audienceOf(page.frontmatter), groups)) continue;
      const meta = { ...conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel }), scope: "team" };
      if (!includeBody) delete meta.body;
      out.push({ ...meta, frontmatter: page.frontmatter });
    } catch {
      // unreadable shared page never hides the rest
    }
  }
  return out;
}

export function getSharedConcept(id, { groups } = {}) {
  const root = sharedDir();
  if (!root) return null;
  const resolved = resolveInside(root, relFromConceptId(id));
  if (!resolved) return null;
  try {
    const page = splitFrontmatter(fs.readFileSync(resolved.abs, "utf8"));
    if (!isValidType(page.frontmatter) || page.frontmatter.visibility !== "team") return null;
    if (!audienceAllows(audienceOf(page.frontmatter), groups)) return null;
    return {
      ...conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel: resolved.rel }),
      scope: "team",
      frontmatter: page.frontmatter,
      backlinks: [],
    };
  } catch {
    return null;
  }
}

// Own concepts win on id collision; the own page is authoritative for its owner.
export function listAllConcepts(opts = {}) {
  const own = listConcepts(opts);
  const seen = new Set(own.map((c) => c.id));
  return [...own, ...listSharedConcepts(opts).filter((c) => !seen.has(c.id))];
}

function resolveSharedTarget(id) {
  const root = sharedDir();
  if (!root) throw new Error("sharing_disabled");
  const resolved = resolveInside(root, relFromConceptId(id));
  if (!resolved) throw new Error("invalid shared path");
  return resolved;
}

export function publishConcept(id, { by = "unknown", groups } = {}) {
  const target = resolveSharedTarget(id).abs;
  const own = getConcept(id);
  if (!own || own.scope !== "own") throw new Error("concept does not exist");
  const audience = audienceOf(own.frontmatter);
  if (!audienceAllows(audience, groups)) throw new Error("publish_not_authorized");
  const source = { id: "knowledge", resource: `knowledge:${by}/${id}`, title: own.title };
  const sources = Array.isArray(own.frontmatter.sources) ? own.frontmatter.sources : [];
  const hasSource = sources.some((s) => s?.resource === source.resource);
  const next = {
    ...own.frontmatter,
    visibility: "team",
    audience,
    sources: hasSource ? sources : [...sources, source],
  };
  const text = dumpPage({ frontmatter: next, body: own.body });
  if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === text) {
    return { ...getSharedConcept(id), published: false, unchanged: true };
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, target);
  return { ...getSharedConcept(id), published: true, unchanged: false };
}

export function unpublishConcept(id) {
  const target = resolveSharedTarget(id).abs;
  if (!fs.existsSync(target)) return false;
  fs.rmSync(target);
  return true;
}

// ── Public read-only publication (openspec: knowledge-publication) ──────────
//
// An explicit, anonymous projection written to its own snapshot directory. It
// never alters the owner's page or the team shared copy, so the public surface
// cannot expose anything that was not explicitly published.
export function publishPublicConcept(id, { groups } = {}) {
  if (!publicationEnabled()) throw new Error("publication_disabled");
  const own = getConcept(id);
  if (!own || own.scope !== "own") throw new Error("concept does not exist");
  if (!audienceAllows(audienceOf(own.frontmatter), groups)) throw new Error("publish_not_authorized");
  const projection = publicProjection(own);
  writePublicProjection(projection);
  return projection;
}

export function unpublishPublicConcept(id) {
  if (!publicationEnabled()) throw new Error("publication_disabled");
  return removePublicProjection(id);
}

export { listPublicProjections, getPublicProjection, publicationEnabled };

function atomicWrite(abs, text) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, abs);
}

// Read-modify-write spans several processes sharing one bundle (HTTP, MCP,
// CLI). atomicWrite only makes one write atomic, so without a bundle-wide lock
// two callers both read v1 and the later whole-page write drops the earlier
// field. The lock is a dotfile (walk skips it); a dead holder is reaped by age.
const LOCK_STALE_MS = 10_000;
let lockDepth = 0;
let sleepBuf = null;

function sleepSync(ms) {
  sleepBuf ||= new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(sleepBuf, 0, 0, ms);
}

export function withBundleLock(fn) {
  if (lockDepth > 0) {
    lockDepth += 1;
    try {
      return fn();
    } finally {
      lockDepth -= 1;
    }
  }
  const lockPath = path.join(ensureDir(), ".knowledge.lock");
  const started = Date.now();
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, "wx");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - started > LOCK_STALE_MS) throw new Error("knowledge_bundle_locked");
      sleepSync(5);
    }
  }
  try {
    fs.writeSync(fd, String(process.pid));
    lockDepth = 1;
    return fn();
  } finally {
    lockDepth = 0;
    try { fs.closeSync(fd); } catch {}
    try { fs.rmSync(lockPath, { force: true }); } catch {}
  }
}

// Rebuild the derived index from the bundle. Full replace keeps it idempotent.
export function rebuildIndex() {
  ensureDir();
  const rels = walkMarkdown(knowledgeDir());
  const pages = [];
  const links = [];
  const ids = new Set();
  for (const rel of rels) {
    try {
      const page = readRel(rel);
      if (!isValidType(page.frontmatter)) continue;
      const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
      ids.add(meta.id);
      pages.push(meta);
      for (const l of extractLinks(page.body)) {
        const r = resolveLink(rel, l.target);
        if (r.kind !== "concept" || r.id === meta.id) continue;
        links.push({ fromId: meta.id, toId: r.id, resolved: false });
      }
      for (const id of meta.related || []) {
        if (id && id !== meta.id) links.push({ fromId: meta.id, toId: id, resolved: false });
      }
    } catch {
      // skip unreadable page
    }
  }
  for (const l of links) l.resolved = ids.has(l.toId);
  getStoragePort().replaceKnowledgeIndex(pages, links);
  // Keep the generated root map in lockstep with the bundle (2026-12-31).
  //
  // Why here: `generateIndexMap` used to be called only from POST /api/knowledge/import
  // and POST /api/knowledge/map. Normal writes (createConcept / writeConcept /
  // deleteConcept / renameConcept) called `rebuildIndex()` — which rebuilds the
  // SQLite search index but NEVER touched `index.md`. The root map was therefore
  // frozen at its last import (2026-12-29 on this machine: 3 links, all marketing),
  // while knowledge-lint.js treats ONLY root `index.md` links as reachability for
  // orphans. Result: 184/184 experience pages were orphans even though
  // `experience/index` listed every one of them, and each re-sync reproduced it.
  //
  // `index.md` is reserved and generated, so refreshing it inside the same
  // bundle-lock-guarded rebuild keeps it deterministic and idempotent, and
  // makes an orphan a real signal again (an unlinked page is now genuinely
  // unlinked, not a victim of a stale map).
  generateIndexMap(knowledgeDir());
  indexReady = true;
  return { pages: pages.length, links: links.length };
}

// Incremental single-concept reindex (2026-12-31).
//
// Why: writeConcept/deleteConcept called rebuildIndex(), which walks every
// markdown file and re-inserts every page into knowledge_fts AND the trigram
// knowledge_fts_v2. At 388 pages one PUT cost ~1s and, worse, blocked the
// single-threaded HTTP server while SQLite ground through both FTS tables —
// a 184-page experience re-sync starved reads into 30s timeouts. A write
// touches one file, so reindex exactly that concept and leave the rest of
// the index alone. The end state matches a full rebuildIndex for this page:
// same page row, same outbound links (resolved against existing pages), same
// FTS text, inbound links flipped, root map refreshed.
export function reindexConcept(rel) {
  const id = conceptIdFromRel(rel);
  const abs = path.join(knowledgeDir(), rel);
  indexReady = true;
  // Generated root files are not concepts: never index them (a full
  // rebuildIndex skips them too — leaving a row here made indexStale true).
  if (isReservedRel(rel)) {
    getStoragePort().removeKnowledgeConcept(id);
    generateIndexMap(knowledgeDir());
    return;
  }
  if (!fs.existsSync(abs)) {
    getStoragePort().removeKnowledgeConcept(id);
    generateIndexMap(knowledgeDir());
    return;
  }
  let page;
  try {
    page = readRel(rel);
  } catch {
    getStoragePort().removeKnowledgeConcept(id);
    generateIndexMap(knowledgeDir());
    return;
  }
  if (!isValidType(page.frontmatter)) {
    getStoragePort().removeKnowledgeConcept(id);
    generateIndexMap(knowledgeDir());
    return;
  }
  const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
  const links = [];
  for (const l of extractLinks(page.body)) {
    const r = resolveLink(rel, l.target);
    if (r.kind !== "concept" || r.id === meta.id) continue;
    links.push({ fromId: meta.id, toId: r.id, resolved: false });
  }
  for (const lid of meta.related || []) {
    if (lid && lid !== meta.id) links.push({ fromId: meta.id, toId: lid, resolved: false });
  }
  getStoragePort().upsertKnowledgeConcept(meta, links);
  generateIndexMap(knowledgeDir());
}

export function writeConcept(options) {
  return withBundleLock(() => writeConceptUnlocked(options));
}

function writeConceptUnlocked({ id, frontmatter, body, rel }) {
  const conceptRel = rel || relFromConceptId(id);
  const resolved = resolveInside(ensureDir(), conceptRel);
  if (!resolved) throw new Error("invalid concept path");
  if (!isValidType(frontmatter)) throw new Error("concept requires a non-empty type");
  const errors = lintConcept({ rel: conceptRel, frontmatter }).filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => d.message).join("; "));
  atomicWrite(resolved.abs, dumpPage({ frontmatter, body: body ?? "" }));
  reindexConcept(conceptRel);
  const concept = getConcept(conceptIdFromRel(conceptRel));
  // An explicitly published page stays in sync: an edit must not leave the
  // anonymous projection serving the old body.
  if (concept && getPublicProjection(concept.id)) writePublicProjection(publicProjection(concept));
  return concept;
}

export function createConcept({
  id,
  type = "Note",
  title,
  description,
  body = "",
  by = "human:unknown",
  space,
  audience,
} = {}) {
  const fullId =
    id || path.posix.join(space || "notes", uniqueSlug(title || type || "concept"));
  const frontmatter = newConceptFrontmatter({ type, title, description, by });
  if (typeof audience === "string" && audience.trim()) frontmatter.audience = audience.trim();
  const seededBody = body && body.trim() ? body : (TEMPLATES[type] ?? "");
  return writeConcept({ id: fullId, frontmatter, body: seededBody });
}

function uniqueSlug(title) {
  const base =
    String(title || "")
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || `concept-${Date.now()}`;
  let id = base;
  let n = 2;
  while (fs.existsSync(path.join(knowledgeDir(), `${id}.md`))) id = `${base}-${n++}`;
  return id;
}

// ── Memory knowledge promotion (openspec: memory-knowledge-promotion 1.1) ───
//
// Yongyi memories nominated by a human/CLI are promoted into the knowledge
// bundle as drafts carrying their full provenance (`sources`) and the origin
// pointer (`promoted_from`). The bundle is the idempotency ledger: one page per
// promoted_from, checked under the bundle lock so concurrent submissions cannot
// create two candidates. A promoted draft is hidden from search until a human
// verifies it (review accept), then it becomes visible. Ordinary drafts keep
// the legacy search behavior pinned by existing tests.

export function normalizePromoteInput(input = {}) {
  const title = typeof input.title === "string" ? input.title : "";
  if (!title.trim()) throw new Error("title is required");
  const promotedFrom = input.promoted_from;
  if (typeof promotedFrom !== "string" || !promotedFrom.trim()) {
    throw new Error("promoted_from is required");
  }
  const sources = input.sources === undefined ? [] : input.sources;
  if (!Array.isArray(sources)) throw new Error("sources must be an array");
  const type = typeof input.type === "string" && input.type.trim() ? input.type.trim() : "Note";
  const body = input.body === undefined || input.body === null ? "" : String(input.body);
  const description = typeof input.description === "string" ? input.description : undefined;
  return { title, body, sources, promoted_from: promotedFrom, type, description };
}

// A promoted candidate is gated on human review (verify). Non-promoted pages
// are untouched so the existing draft-search contract stays intact.
export function isSearchVisible(concept) {
  if (!concept) return false;
  const promotedFrom = concept.frontmatter?.promoted_from;
  if (typeof promotedFrom === "string" && promotedFrom.trim()) {
    return concept.trust === "human-reviewed";
  }
  return true;
}

function uniquePromotedId(title) {
  const base = uniqueSlug(title || "promoted");
  let id = `promotions/${base}`;
  let n = 2;
  while (fs.existsSync(path.join(knowledgeDir(), relFromConceptId(id)))) {
    id = `promotions/${base}-${n++}`;
  }
  return id;
}

export function promoteConcept(options = {}) {
  const input = normalizePromoteInput(options);
  const by = typeof options.by === "string" && options.by.trim() ? options.by : "process:promote";
  return withBundleLock(() => {
    const existing = listConcepts({ includeBody: false }).find(
      (c) => c.frontmatter?.promoted_from === input.promoted_from,
    );
    if (existing) {
      return { page: getConcept(existing.id), duplicate: true };
    }
    const id = uniquePromotedId(input.title);
    const frontmatter = newConceptFrontmatter({
      type: input.type,
      title: input.title,
      description: input.description,
      by,
      status: "draft",
    });
    frontmatter.sources = input.sources;
    frontmatter.promoted_from = input.promoted_from;
    const page = writeConceptUnlocked({ id, frontmatter, body: input.body });
    // Reuse the existing review queue: a citation row is what puts a concept
    // into proposeReviewQueue. The candidate is unverified, so the queue shows
    // it with the `unverified` reason until a human accepts (verify).
    try {
      getStoragePort().recordKnowledgeCitations([
        {
          concept_id: id,
          at: new Date().toISOString(),
          via: "cite",
          ref: input.promoted_from,
        },
      ]);
    } catch {
      // The page is written; a ledger write failure must not undo the promotion.
    }
    return { page, duplicate: false };
  });
}

export function deleteConcept(id) {
  return withBundleLock(() => deleteConceptUnlocked(id));
}

function deleteConceptUnlocked(id) {
  const resolved = resolveInside(knowledgeDir(), relFromConceptId(id));
  if (!resolved) return false;
  const abs = resolved.abs;
  if (!fs.existsSync(abs)) return false;
  fs.rmSync(abs);
  reindexConcept(relFromConceptId(id));
  // Deleting the source withdraws its public projection: the anonymous surface
  // must 404 instead of serving the old body. Idempotent when nothing was published.
  removePublicProjection(id);
  return true;
}

export function updateConceptFrontmatter(id, patch) {
  return withBundleLock(() => updateConceptFrontmatterUnlocked(id, patch));
}

function updateConceptFrontmatterUnlocked(id, patch) {
  const concept = getConcept(id);
  if (!concept) throw new Error("concept does not exist");
  const frontmatter = { ...concept.frontmatter, ...patch };
  return writeConcept({ id, frontmatter, body: concept.body });
}

export function verifyConcept(id, humanId) {
  return withBundleLock(() => verifyConceptUnlocked(id, humanId));
}

function verifyConceptUnlocked(id, humanId) {
  const who = String(humanId || "").trim();
  if (!who.startsWith("human:")) throw new Error("verification requires a human:<id> actor");
  const concept = getConcept(id);
  if (!concept) throw new Error("concept does not exist");
  const prev = Array.isArray(concept.frontmatter.verified)
    ? concept.frontmatter.verified
    : concept.frontmatter.verified
      ? [concept.frontmatter.verified]
      : [];
  const verified = [...prev, { by: who, at: new Date().toISOString() }];
  return writeConcept({ id, frontmatter: { ...concept.frontmatter, verified }, body: concept.body });
}

// ── Freshness review (openspec: knowledge-freshness-review 1.1) ─────────────
//
// Stale pages are those whose frontmatter `stale_after` has passed. Naming
// them (most overdue first) lets a human reviewer verify each page instead of
// letting rot happen silently. Overdue days are whole days past `stale_after`.
const DAY_MS = 24 * 60 * 60 * 1000;

export function listStaleConcepts({ limit = 50, now = Date.now() } = {}) {
  const rows = [];
  for (const concept of listConcepts({ includeBody: false })) {
    const staleAt = staleAfter(concept.frontmatter);
    if (staleAt == null || now < staleAt) continue;
    rows.push({
      ...concept,
      overdue_days: Math.floor((now - staleAt) / DAY_MS),
      verifiedAt: concept.verifiedAt ?? null,
      stale_after: concept.frontmatter?.stale_after ?? null,
    });
  }
  rows.sort((a, b) => b.overdue_days - a.overdue_days || a.id.localeCompare(b.id));
  const requested = Number(limit);
  const max = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 50;
  return rows.slice(0, max);
}

// ── Bulk authoring operations (openspec: knowledge-authoring-ops) ────────────
//
// Each item is attempted independently: one bad id cannot roll back or abort
// the rest. The caller gets a per-item report and decides what to retry. That
// is deliberate — the bundle is the source of truth and a partial success is
// still real, unlike a transaction spanning files and the shared copy.

export const BULK_ACTIONS = new Set(["publish", "status", "tags", "review"]);
const BULK_STATUSES = new Set(["draft", "stable", "deprecated"]);

export function bulkConcepts({ ids = [], action, status, supersededBy, tags, by = "unknown" } = {}) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!list.length) throw new Error("ids is required");
  if (!BULK_ACTIONS.has(action)) throw new Error(`unknown bulk action: ${action}`);
  if (action === "status" && !BULK_STATUSES.has(status)) {
    throw new Error(`status must be one of ${[...BULK_STATUSES].join(", ")}`);
  }
  if (action === "tags" && (!Array.isArray(tags) || tags.some((t) => typeof t !== "string"))) {
    throw new Error("tags must be an array of strings");
  }
  if (action === "review" && !String(by || "").startsWith("human:")) {
    throw new Error("verification requires a human:<id> actor");
  }

  const results = list.map((id) => {
    try {
      if (action === "publish") {
        const page = publishConcept(id, { by });
        return { id, ok: true, published: page.published, unchanged: page.unchanged };
      }
      if (action === "status") {
        const patch = { status };
        if (status === "deprecated" && supersededBy) patch.superseded_by = supersededBy;
        const page = updateConceptFrontmatter(id, patch);
        return { id, ok: true, status: page.status, supersededBy: page.supersededBy };
      }
      if (action === "tags") {
        const page = updateConceptFrontmatter(id, { tags: tags.map((t) => t.trim()).filter(Boolean) });
        return { id, ok: true, tags: page.tags };
      }
      const page = verifyConcept(id, by);
      return { id, ok: true, trust: page.trust, verifiedAt: page.verifiedAt };
    } catch (err) {
      return { id, ok: false, error: err.message };
    }
  });
  const succeeded = results.filter((r) => r.ok).length;
  return { action, total: list.length, succeeded, failed: list.length - succeeded, results };
}

export function addLink(fromId, toId, options = {}) {
  return withBundleLock(() => addLinkUnlocked(fromId, toId, options));
}

function addLinkUnlocked(fromId, toId, { remove = false } = {}) {
  const concept = getConcept(fromId);
  if (!concept) throw new Error("concept does not exist");
  const target = `/${relFromConceptId(toId)}`;
  const marker = `[${toId}](${target})`;
  if (remove) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const next = concept.body.replace(new RegExp(`\\s*${escaped}`, "g"), "").trimEnd();
    return writeConcept({ id: fromId, frontmatter: concept.frontmatter, body: next });
  }
  if (concept.body.includes(marker)) return concept;
  const body = `${concept.body.trimEnd()}\n\n${marker}\n`;
  return writeConcept({ id: fromId, frontmatter: concept.frontmatter, body });
}

// ── Rename with full link rewrite ───────────────────────────────────────────
//
// A concept id is its path, so renaming is a move plus a rewrite of every
// Markdown link that resolved to the old id. All writes happen synchronously
// against one bundle, then the index is rebuilt once; readers never see a
// half-renamed state between calls.

function rewriteLinkTargets(body, fromRel, oldId, newRel) {
  return String(body).replace(/\[([^\]]*)\]\(\s*([^)\s]+)([^)]*)\)/g, (whole, text, target) => {
    const resolved = resolveLink(fromRel, target);
    if (resolved.kind !== "concept" || resolved.id !== oldId) return whole;
    const anchor = target.includes("#") ? `#${target.split("#").slice(1).join("#")}` : "";
    return `[${text}](/${newRel}${anchor})`;
  });
}

// related ids are bare concept ids; superseded_by may carry a leading slash and
// .md. Keep the caller's shape, rewrite only the path.
function rewriteConceptRef(value, oldId, newId) {
  if (typeof value !== "string") return value;
  const bare = value.replace(/^\//, "").replace(/\.md$/i, "");
  const oldBare = String(oldId).replace(/^\//, "").replace(/\.md$/i, "");
  if (bare !== oldBare) return value;
  return `${value.startsWith("/") ? "/" : ""}${newId}${/\.md$/i.test(value) ? ".md" : ""}`;
}

function rewriteFrontmatterRefs(frontmatter, oldId, newId) {
  if (!frontmatter || typeof frontmatter !== "object") return frontmatter;
  let next = frontmatter;
  if (Array.isArray(frontmatter.related)) {
    const related = frontmatter.related.map((v) => rewriteConceptRef(v, oldId, newId));
    if (related.some((v, i) => v !== frontmatter.related[i])) next = { ...next, related };
  }
  if (frontmatter.superseded_by !== undefined) {
    const superseded = rewriteConceptRef(frontmatter.superseded_by, oldId, newId);
    if (superseded !== frontmatter.superseded_by) next = { ...next, superseded_by: superseded };
  }
  return next;
}

export function renameConcept(oldId, newId, options = {}) {
  return withBundleLock(() => renameConceptUnlocked(oldId, newId, options));
}

function renameConceptUnlocked(oldId, newId, { keepStub = false, by = "process:rename" } = {}) {
  const oldRel = relFromConceptId(oldId);
  const newRel = relFromConceptId(newId);
  const oldPath = resolveInside(ensureDir(), oldRel);
  const newPath = resolveInside(knowledgeDir(), newRel);
  if (!oldPath || !newPath) throw new Error("invalid concept path");
  const oldAbs = oldPath.abs;
  const newAbs = newPath.abs;
  if (!fs.existsSync(oldAbs)) throw new Error("concept does not exist");
  if (fs.existsSync(newAbs)) throw new Error("rename target already exists");
  const moved = getConcept(oldId);
  if (!moved) throw new Error("concept is not a valid concept");

  const newConceptId = newId.replace(/\.md$/i, "");
  const rewritten = [];
  for (const rel of walkMarkdown(knowledgeDir())) {
    if (rel === oldRel) continue;
    const page = readRel(rel);
    const body = rewriteLinkTargets(page.body, rel, oldId, newRel);
    const frontmatter = rewriteFrontmatterRefs(page.frontmatter, oldId, newConceptId);
    if (body !== page.body || frontmatter !== page.frontmatter) {
      rewritten.push({ rel, frontmatter, body });
    }
  }
  const movedBody = rewriteLinkTargets(moved.body, oldRel, oldId, newRel);
  const movedFrontmatter = rewriteFrontmatterRefs(moved.frontmatter, oldId, newConceptId);
  for (const item of rewritten) {
    atomicWrite(path.join(knowledgeDir(), item.rel), dumpPage({ frontmatter: item.frontmatter, body: item.body }));
  }
  atomicWrite(newAbs, dumpPage({ frontmatter: movedFrontmatter, body: movedBody }));
  fs.rmSync(oldAbs);
  if (keepStub) {
    const stub = {
      type: moved.type || "Note",
      title: moved.title,
      status: "deprecated",
      superseded_by: `/${newRel}`,
      generated: { by, at: new Date().toISOString() },
    };
    atomicWrite(oldAbs, dumpPage({ frontmatter: stub, body: `Moved to [${moved.title}](/${newRel}).\n` }));
  }
  rebuildIndex();
  // The old id no longer names a live page; its projection must not keep
  // serving the old body under the old address.
  removePublicProjection(oldId);
  return getConcept(conceptIdFromRel(newRel));
}

// ── Search (structure-aware) ────────────────────────────────────────────────
//
// Lexical terms are OR'd like the document index. CJK routing reuses the
// measured rule: trigram only serves >=3-character windows, so shorter CJK
// queries go to unicode61 and then to the LIKE escape hatch.

function matchExprFor(query) {
  const terms = String(query || "")
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter(Boolean)
    .map((t) => `"${t}"`);
  return terms.length ? terms.join(" OR ") : null;
}

const hasNonAscii = (s) => /\P{ASCII}/u.test(s);

const TRUST_RANK = { "human-reviewed": 3, "machine-confirmed": 2, unverified: 1 };

function lexicalConceptHits(query, { limit = 10 } = {}) {
  const expr = matchExprFor(query);
  if (!expr) return [];
  const q = String(query);
  const viaTrigram = hasNonAscii(q) && q.trim().length >= 3;
  let rows = viaTrigram ? getStoragePort().searchKnowledgeFtsTrigram(expr, { limit }) : getStoragePort().searchKnowledgeFts(expr, { limit });
  let via = viaTrigram ? "trigram" : "fts";
  if (!rows.length) {
    rows = getStoragePort().searchKnowledgeFts(expr, { limit });
    via = "fts";
  }
  if (!rows.length) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    rows = getStoragePort().likeKnowledgePages(like, { limit });
    via = "like";
  }
  return rows.map((r) => ({ id: r.id, title: r.title, snippet: r.snippet || "", via }));
}

function decorate(hit, { expansion = false } = {}) {
  const row = getStoragePort().getKnowledgePageRow(hit.id);
  if (!row) return null;
  // Live, not the index column: `stale_after` can pass between writes, and the
  // column keeps the value it was built with.
  let stale = Boolean(row.stale);
  try {
    stale = isStale(readRel(row.rel).frontmatter);
  } catch {
    // unreadable page: fall back to the index value
  }
  const base = {
    kind: "concept",
    id: row.id,
    scope: "own",
    title: row.title || row.id,
    type: row.type || "",
    status: row.status,
    trust: row.trust,
    stale,
    supersededBy: row.superseded_by || null,
    snippet: hit.snippet,
    via: hit.via,
    expansion,
  };
  if (row.type === "Attested Computation") {
    const latest = getStoragePort().latestKnowledgeAttestation(row.id);
    base.attested = latest?.verdict || "unknown";
    base.computedAt = latest?.computedAt || null;
  }
  return base;
}

// Rank: deprecated resolves to its replacement; stale and low trust sort down.
function overlapScore(text, query) {
  const hay = String(text || "").toLowerCase();
  const terms = String(query || "").split(/\s+/).filter(Boolean);
  if (!hay || !terms.length) return 0;
  return terms.filter((t) => hay.includes(t)).length / terms.length;
}

function priorScore(hit) {
  let s = 0;
  s += (TRUST_RANK[hit.trust] || 0) / 10;
  if (hit.stale) s -= 1;
  if (hit.status === "draft") s -= 0.1;
  return s;
}

// Follow superseded_by to a live concept. A dangling or cyclic chain has no
// current answer, so search must not fall back to the deprecated page.
function resolveReplacement(id) {
  let current = String(id ?? "").replace(/^\//, "").replace(/\.md$/i, "");
  const seen = new Set();
  while (current && !seen.has(current)) {
    seen.add(current);
    const concept = getConcept(current);
    if (!concept) return null;
    if (concept.status !== "deprecated") return concept;
    current = concept.supersededBy ? String(concept.supersededBy).replace(/^\//, "").replace(/\.md$/i, "") : "";
  }
  return null;
}

export function searchConceptsWithDiagnostics(query, { limit = 10, includeDeprecated = false, includeStale = false, groups } = {}) {
  assertIndexReady();
  // Excluded stale hits still occupy the lexical window, so overscan to keep a
  // stale cluster from starving fresh matches off the page.
  // shortcut: fixed overscan, widen to a paging loop if bundles exceed ~100 matches per term.
  const window = includeStale ? Math.max(limit * 2, 10) : Math.max(limit * 10, 100);
  const base = lexicalConceptHits(query, { limit: window });
  const seen = new Set();
  const hits = [];
  for (const raw of base) {
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    const hit = decorate(raw);
    if (!hit) continue;
    if (!isSearchVisible(getConcept(hit.id))) continue;
    if (hit.status === "deprecated") {
      if (hit.supersededBy) {
        const replacement = resolveReplacement(hit.supersededBy);
        const replHit = replacement && {
          kind: "concept",
          id: replacement.id,
          title: replacement.title,
          type: replacement.type,
          status: replacement.status,
          trust: replacement.trust,
          stale: replacement.stale,
          supersededBy: null,
          snippet: hit.snippet,
          via: hit.via,
          expansion: false,
          replacementOf: hit.id,
        };
        if (replHit && !seen.has(replHit.id)) {
          seen.add(replHit.id);
          hits.push(replHit);
        }
        continue;
      }
      if (!includeDeprecated) continue;
    }
    hits.push(hit);
  }

  // One-hop expansion over links/backlinks, bounded.
  const EXPAND_LIMIT = 5;
  const q = String(query || "").toLowerCase();
  const slots = Math.max(0, Number(process.env.KNOWLEDGE_EXPANSION_SLOTS) || 0);
  const expansions = [];
  for (const hit of hits.slice(0, 3)) {
    const concept = getConcept(hit.id);
    if (!concept || !isSearchVisible(concept)) continue;
    const targets = new Set([
      ...extractLinks(concept.body)
        .map((l) => resolveLink(relFromConceptId(hit.id), l.target))
        .filter((r) => r.kind === "concept" && !seen.has(r.id))
        .map((r) => r.id),
      ...(concept.backlinks || []).map((b) => b.fromId).filter((id) => !seen.has(id)),
      ...(concept.related || []).filter((id) => !seen.has(id)),
    ]);
    for (const id of targets) {
      if (expansions.length >= EXPAND_LIMIT) break;
      if (!isSearchVisible(getConcept(id))) continue;
      seen.add(id);
      const raw = { id, title: "", snippet: "", via: "link" };
      const hit = decorate(raw, { expansion: true });
      if (hit) {
        if (slots > 0) {
          const c = getConcept(id);
          hit.overlap = overlapScore(`${c?.title || ""} ${c?.description || ""} ${c?.body || ""}`, q);
        }
        expansions.push(hit);
      }
    }
    if (expansions.length >= EXPAND_LIMIT) break;
  }

  const sharedHits = listSharedConcepts({ includeBody: true, groups })
    .filter((c) => !seen.has(c.id))
    .filter((c) => isSearchVisible(c))
    .filter((c) => {
      const hay = `${c.title}\n${c.description}\n${c.body || ""}`.toLowerCase();
      return q && hay.includes(q);
    })
    .slice(0, limit)
    .map((c) => ({
      kind: "concept",
      id: c.id,
      scope: "team",
      title: c.title,
      type: c.type,
      status: c.status,
      trust: c.trust,
      stale: c.stale,
      supersededBy: c.supersededBy,
      snippet: String(c.body || "").slice(0, 160),
      via: "shared",
      expansion: false,
    }));

  const n = Math.max(1, Math.min(20, limit));
  const candidates = [...hits, ...expansions, ...sharedHits];
  // Stale pages are past `stale_after`: default results hide them so a caller
  // never mistakes rot for current knowledge. `includeStale` returns them
  // marked (`stale: true`) instead of hidden. Report what was withheld so the
  // caller can tell "no fresh answer" from "no stale answer either".
  const excludedStale = includeStale
    ? []
    : candidates.filter((h) => h.stale).map((h) => ({ id: h.id, title: h.title }));
  const scored = candidates
    .filter((h) => includeStale || !h.stale)
    .map((h) => {
      const expPenalty = h.expansion ? (slots > 0 ? 0.2 * (h.overlap || 0) - 0.2 : -0.5) : 0;
      return { ...h, score: priorScore(h) + expPenalty - (h.scope === "team" ? 0.2 : 0) };
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  let output = scored;
  if (slots > 0) {
    const direct = scored.filter((h) => !h.expansion);
    const exp = scored.filter((h) => h.expansion && (h.overlap || 0) > 0);
    const take = Math.min(slots, n);
    const head = direct.slice(0, Math.max(0, n - take));
    const chosen = exp.slice(0, take);
    const rest = scored.filter((h) => !head.includes(h) && !chosen.includes(h));
    output = [...head, ...chosen, ...rest];
  }
  const results = output.slice(0, n).map(({ score, ...h }) => h);
  // Record search citations (best-effort, never fails the search)
  try {
    const citations = results.map((h) => ({ concept_id: h.id, via: "search" }));
    getStoragePort().recordKnowledgeCitations(citations);
  } catch {}
  // The search ledger had a writer (`recordKnowledgeSearch`) but NO caller
  // anywhere in the repo — `/api/knowledge/metrics` therefore reported
  // `search.total=0` and `citationRate=null` no matter how many real searches
  // happened. Record every real search on the same path that records its
  // citations, so the two counters stay in step (us-mkf-governance-live.A1).
  try {
    getStoragePort().recordKnowledgeSearch({ query, conceptHits: results.length });
  } catch {}
  return { hits: results, excludedStale };
}

export function searchConcepts(query, opts) {
  return searchConceptsWithDiagnostics(query, opts).hits;
}

// ── Source projections ──────────────────────────────────────────────────────

export function sourceConceptId(docId) {
  return `sources/${docId}`;
}

export function projectDocument(doc) {
  if (!doc?.id) return null;
  const id = sourceConceptId(doc.id);
  const existing = getConcept(id);
  const frontmatter = {
    type: "Source",
    title: doc.name || doc.id,
    description: existing?.frontmatter?.description || `入库文档：${doc.name || doc.id}`,
    status: "stable",
    generated: existing?.frontmatter?.generated || {
      by: "process:document-ingest",
      at: doc.addedAt || new Date().toISOString(),
    },
    sources: [{ id: String(doc.id), resource: `doc:${doc.id}`, title: doc.name || doc.id }],
  };
  const body = `原始文件：${doc.name || doc.id}\n\n用 library 工具读取：\`doc_id=${doc.id}\`。\n`;
  if (existing && existing.body === body && JSON.stringify(existing.frontmatter) === JSON.stringify(frontmatter)) {
    return existing;
  }
  return writeConcept({ id, frontmatter, body });
}

export function removeDocumentProjection(docId) {
  return deleteConcept(sourceConceptId(docId));
}

// A `sources/` page is a disposable projection only when document ingest
// generated it. The space itself is user-writable (`space: "sources"`), so a
// bare id prefix must never be enough to delete a page.
function isDocumentProjection(frontmatter) {
  if (!frontmatter) return false;
  if (frontmatter.generated?.by === "process:document-ingest") return true;
  const src = Array.isArray(frontmatter.sources) ? frontmatter.sources[0] : null;
  return typeof src?.resource === "string" && src.resource.startsWith("doc:");
}

export function reconcileSourceProjections(documents = []) {
  const live = new Set(documents.map((d) => sourceConceptId(d.id)));
  for (const concept of listConcepts({ includeBody: false })) {
    if (!concept.id.startsWith("sources/")) continue;
    if (live.has(concept.id)) continue;
    if (!isDocumentProjection(concept.frontmatter)) continue;
    deleteConcept(concept.id);
  }
}

export function isKnowledgeReady() {
  try {
    return fs.existsSync(knowledgeDir());
  } catch {
    return false;
  }
}

// ── Citation declaration (openspec: knowledge-usage-evidence 5.2) ─────────────
// Callers explicitly declare they cited certain concepts. Only 'cite' via is
// recorded; this is separate from automatic search citations.

export function declareCitations(conceptIds, { ref } = {}) {
  if (!Array.isArray(conceptIds) || !conceptIds.length) return 0;
  const now = new Date().toISOString();
  const citations = conceptIds
    .map((id) => String(id).trim())
    .filter(Boolean)
    .map((id) => ({ concept_id: id, at: now, via: "cite", ref: ref ? String(ref).slice(0, 500) : null }));
  return getStoragePort().recordKnowledgeCitations(citations);
}

// ── Review queue (openspec: knowledge-usage-evidence 5.5) ──────────────────────
// AI proposes concepts for human review based on citation signals. Human accepts
// (writes human: verification event), ignores (enters cooldown), or new evidence
// breaks cooldown.

const REVIEW_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function proposeReviewQueue({ since, limit = 50 } = {}) {
  const agg = getStoragePort().aggregateKnowledgeCitations({ since });
  const now = Date.now();
  const inCooldown = (conceptId) => {
    const lastIgnore = getStoragePort().listKnowledgeCitations({ conceptId, via: "ignore" })[0];
    return lastIgnore && (now - Date.parse(lastIgnore.at)) < REVIEW_COOLDOWN_MS;
  };
  const byId = new Map();
  const proposalFor = (concept) => {
    let p = byId.get(concept.id);
    if (!p) {
      p = {
        conceptId: concept.id,
        title: concept.title,
        trust: concept.trust,
        hitCount: 0,
        citeCount: 0,
        lastUsedAt: null,
        supersededBy: concept.supersededBy,
        reasons: [],
      };
      byId.set(concept.id, p);
    }
    return p;
  };
  for (const row of agg) {
    const concept = getConcept(row.conceptId);
    if (!concept) continue;
    // Skip if already human-reviewed
    if (concept.trust === "human-reviewed") continue;
    // Check cooldown: last ignore event for this concept
    if (inCooldown(row.conceptId)) continue;
    const p = proposalFor(concept);
    p.hitCount = row.hitCount;
    p.citeCount = row.citeCount;
    p.lastUsedAt = row.lastUsedAt;
    if (row.citeCount > 0) p.reasons.push(`cited ${row.citeCount}x`);
    if (row.hitCount > 10) p.reasons.push(`searched ${row.hitCount}x`);
    if (concept.trust === "unverified") p.reasons.push("unverified");
    if (concept.supersededBy) p.reasons.push(`superseded by ${concept.supersededBy}`);
  }
  // Freshness: a page past `stale_after` that no one has verified since it
  // expired is exactly the rot nobody was told about. A verification at or
  // after `stale_after` means the content was re-checked, so it drops out.
  for (const concept of listConcepts({ includeBody: false })) {
    const staleAt = staleAfter(concept.frontmatter);
    if (staleAt == null || now < staleAt) continue;
    if (concept.verifiedAt && Date.parse(concept.verifiedAt) >= staleAt) continue;
    if (inCooldown(concept.id)) continue;
    proposalFor(concept).reasons.push(`stale ${Math.floor((now - staleAt) / DAY_MS)} days`);
  }
  const proposals = [...byId.values()].map(({ reasons, ...p }) => ({
    ...p,
    reason: reasons.join("; "),
    stale: reasons.some((r) => r.startsWith("stale ")),
  }));
  // Sort: freshness rot first — it is the one reason a page must not be served
  // as current — then superseded, citeCount desc, hitCount desc. Sorting stale
  // last would let a long citation list slice it away at the limit.
  return proposals
    .sort((a, b) => Number(b.stale) - Number(a.stale) || (b.supersededBy ? 1 : 0) - (a.supersededBy ? 1 : 0) || b.citeCount - a.citeCount || b.hitCount - a.hitCount)
    .slice(0, limit)
    .map(({ stale, ...p }) => p);
}

export function acceptReviewProposal(conceptId, humanId) {
  const who = String(humanId || "").trim();
  if (!who.startsWith("human:")) throw new Error("review acceptance requires a human:<id> actor");
  return verifyConcept(conceptId, who);
}

export function ignoreReviewProposal(conceptId, { reason } = {}) {
  // Record an 'ignore' citation to establish cooldown
  const now = new Date().toISOString();
  getStoragePort().recordKnowledgeCitations([{ concept_id: conceptId, at: now, via: "ignore", ref: reason ? String(reason).slice(0, 500) : null }]);
  return { ok: true, conceptId, ignoredAt: now };
}

// ── Knowledge feed (openspec: knowledge-feed 6.1/6.2/6.3) ─────────────────────

const SLICE_KEYS = new Set(["types", "min_trust", "status", "tags", "spaces", "map", "include_deprecated"]);
const VALID_TRUST = new Set(["unverified", "machine-confirmed", "human-reviewed"]);
const VALID_STATUS = new Set(["draft", "stable", "deprecated"]);

export function normalizeSlice(slice) {
  if (!slice || typeof slice !== "object") throw new Error("slice must be an object");
  const unknown = Object.keys(slice).filter((k) => !SLICE_KEYS.has(k));
  if (unknown.length) throw new Error(`unknown slice keys: ${unknown.join(", ")}`);
  const out = {};
  if (slice.types) {
    if (!Array.isArray(slice.types)) throw new Error("types must be array");
    out.types = slice.types.filter((t) => KNOWLEDGE_TYPES.includes(t));
  }
  if (slice.min_trust) {
    if (!VALID_TRUST.has(slice.min_trust)) throw new Error(`min_trust must be one of ${[...VALID_TRUST].join(", ")}`);
    out.min_trust = slice.min_trust;
  }
  if (slice.status) {
    if (!Array.isArray(slice.status)) throw new Error("status must be array");
    out.status = slice.status.filter((s) => VALID_STATUS.has(s));
  }
  if (slice.tags) {
    if (!Array.isArray(slice.tags)) throw new Error("tags must be array");
    out.tags = slice.tags.map((t) => String(t).trim()).filter(Boolean);
  }
  if (slice.spaces) {
    if (!Array.isArray(slice.spaces)) throw new Error("spaces must be array");
    out.spaces = slice.spaces.map((s) => String(s).trim()).filter(Boolean);
  }
  if (slice.map) {
    if (typeof slice.map !== "string") throw new Error("map must be a string (MOC concept id)");
    out.map = slice.map;
  }
  if (slice.include_deprecated !== undefined) {
    out.include_deprecated = Boolean(slice.include_deprecated);
  }
  // Default min_trust to human-reviewed if not specified
  if (!out.min_trust) out.min_trust = "human-reviewed";
  return out;
}

export function sliceMatches(slice, concept) {
  // types
  if (slice.types && !slice.types.includes(concept.type)) return false;
  // min_trust
  const trustRank = { unverified: 1, "machine-confirmed": 2, "human-reviewed": 3 };
  if (slice.min_trust && trustRank[concept.trust] < trustRank[slice.min_trust]) return false;
  // status
  if (slice.status && !slice.status.includes(concept.status)) return false;
  // tags
  if (slice.tags && slice.tags.length) {
    const conceptTags = Array.isArray(concept.tags) ? concept.tags : [];
    if (!slice.tags.some((t) => conceptTags.includes(t))) return false;
  }
  // spaces (prefix match on concept id)
  if (slice.spaces && slice.spaces.length) {
    if (!slice.spaces.some((sp) => concept.id.startsWith(sp))) return false;
  }
  // map (MOC reachability - simplified: check if concept is in map's subtree via links)
  // For now, skip map filtering as it requires graph traversal
  // include_deprecated
  if (!slice.include_deprecated && concept.status === "deprecated") return false;
  return true;
}

export function filterBySlice(concepts, slice, { relaxRejected = false } = {}) {
  const normalized = normalizeSlice(slice);
  const results = [];
  const rejected = [];
  for (const c of concepts) {
    if (sliceMatches(normalized, c)) {
      results.push(c);
    } else {
      rejected.push({ id: c.id, reason: "slice mismatch" });
    }
  }
  if (!relaxRejected && rejected.length) {
    throw { code: "SLICE_VIOLATION", rejected: rejected.map((r) => r.id) };
  }
  return { results, rejected };
}

// Feed management (CRUD + rotate/disable/enable/delete)
export function createFeed({ id, ownerScope, label, slice, expiresAt } = {}) {
  const normalized = normalizeSlice(slice);
  return getStoragePort().createKnowledgeFeed({ id, ownerScope, label, slice: normalized, expiresAt });
}

export function getFeed(id) {
  return getStoragePort().getKnowledgeFeed(id);
}

export function listFeeds({ ownerScope } = {}) {
  return getStoragePort().listKnowledgeFeeds({ ownerScope });
}

export function updateFeed(id, patch) {
  if (patch.slice) patch.slice = normalizeSlice(patch.slice);
  return getStoragePort().updateKnowledgeFeed(id, patch);
}

export function rotateFeed(id) {
  return getStoragePort().rotateKnowledgeFeedKey(id);
}

export function disableFeed(id) {
  return getStoragePort().updateKnowledgeFeed(id, { disabledAt: new Date().toISOString() });
}

export function enableFeed(id) {
  return getStoragePort().updateKnowledgeFeed(id, { disabledAt: null });
}

export function deleteFeed(id) {
  return getStoragePort().deleteKnowledgeFeed(id);
}

// Read path with feed enforcement
export function searchConceptsWithFeed(query, { limit = 10, includeDeprecated = false, groups, feedId } = {}) {
  const results = searchConcepts(query, { limit: limit * 2, includeDeprecated, groups });
  if (!feedId) return { results, feed: null };
  const feed = getFeed(feedId);
  if (!feed) throw { code: "FEED_NOT_FOUND", feedId };
  if (feed.disabledAt) throw { code: "FEED_DISABLED", feedId };
  if (feed.expiresAt && Date.parse(feed.expiresAt) < Date.now()) throw { code: "FEED_EXPIRED", feedId };
  const { results: filtered, rejected } = filterBySlice(results, feed.slice);
  getStoragePort().recordKnowledgeFeedRead(feedId);
  return {
    results: filtered.slice(0, limit),
    feed: { id: feed.id, sliceHash: feed.sliceHash },
    rejected: rejected.length ? rejected : undefined,
  };
}

export function getConceptWithFeed(id, { feedId } = {}) {
  const concept = getConcept(id);
  if (!concept) return null;
  if (!feedId) return { concept, feed: null };
  const feed = getFeed(feedId);
  if (!feed) throw { code: "FEED_NOT_FOUND", feedId };
  if (feed.disabledAt) throw { code: "FEED_DISABLED", feedId };
  if (feed.expiresAt && Date.parse(feed.expiresAt) < Date.now()) throw { code: "FEED_EXPIRED", feedId };
  // Check if concept matches slice
  if (!sliceMatches(feed.slice, concept)) {
    // If deprecated and has supersededBy, return the replacement
    if (concept.status === "deprecated" && concept.supersededBy) {
      const replacement = getConcept(concept.supersededBy.replace(/\.md$/, "").replace(/^\//, ""));
      if (replacement && sliceMatches(feed.slice, replacement)) {
        return { concept: replacement, feed: { id: feed.id, sliceHash: feed.sliceHash }, replaced: true };
      }
    }
    throw { code: "FEED_VIOLATION", conceptId: id, feedId };
  }
  getStoragePort().recordKnowledgeFeedRead(feedId);
  return { concept, feed: { id: feed.id, sliceHash: feed.sliceHash } };
}

export { statusOf, isStale, supersededBy, trustTier };
