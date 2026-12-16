// ── Public read-only publication (openspec: knowledge-publication) ──────────
//
// A public publication is an explicit, separate artifact: publishing for the
// public writes a stripped projection (JSON) into KNOWLEDGE_PUBLIC_DIR and
// touches neither the owner's page nor the team shared copy. The gateway reads
// this same directory directly, so an anonymous request never needs a cell.
// Disabled (not created) when KNOWLEDGE_PUBLIC_DIR is unset — the same
// degrade-open convention as team sharing.

import fs from "node:fs";
import path from "node:path";

// The public projection directory is injected by the caller; unset = disabled.
let configuredPublicDir = null;
let publicDirResolver = null;

export function setPublicDirResolver(fn) {
  publicDirResolver = fn;
}

export function setPublicDir(dir) {
  configuredPublicDir = dir ? path.resolve(dir) : null;
}

export function publicDir() {
  return publicDirResolver?.() ?? configuredPublicDir;
}

export function publicationEnabled() {
  return Boolean(publicDir());
}

// Reader-facing fields only. Provenance/ACL internals (sources, generated,
// verified, audience, visibility, rel paths) MUST NOT reach an anonymous reader.
// `artifacts` is projected as a bare reference list (sha256/name/mime/bytes):
// the anonymous artifact route admits exactly the shas listed here.
export function publicProjection(concept) {
  const artifacts = Array.isArray(concept.frontmatter?.artifacts) || Array.isArray(concept.artifacts)
    ? (concept.frontmatter?.artifacts ?? concept.artifacts)
        .filter((a) => a && typeof a.sha256 === "string" && /^[0-9a-f]{64}$/.test(a.sha256))
        .map((a) => ({
          sha256: a.sha256,
          name: typeof a.name === "string" && a.name ? a.name : a.sha256.slice(0, 12),
          mime: typeof a.mime === "string" && a.mime ? a.mime : "application/octet-stream",
          bytes: Number.isFinite(a.bytes) ? a.bytes : null,
        }))
    : [];
  return {
    id: concept.id,
    type: concept.type || "",
    title: concept.title || concept.id,
    description: concept.description || "",
    status: concept.status || "stable",
    body: concept.body ?? "",
    artifacts,
  };
}

// <public>/<id>.json, contained to the public dir. Null when disabled or the
// id escapes the root.
function projectionFile(id) {
  const root = publicDir();
  if (!root) return null;
  const rel = `${String(id).replace(/\\/g, "/").replace(/\.md$/i, "")}.json`;
  const target = path.resolve(path.join(root, rel));
  return target.startsWith(path.resolve(root) + path.sep) ? target : null;
}

function walkJson(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJson(abs, out);
    else if (ent.isFile() && ent.name.endsWith(".json")) out.push(abs);
  }
  return out;
}

function readProjection(abs) {
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
    return parsed && typeof parsed === "object" && typeof parsed.id === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function listPublicProjections() {
  const root = publicDir();
  if (!root) return [];
  return walkJson(root).map(readProjection).filter(Boolean);
}

export function getPublicProjection(id) {
  const file = projectionFile(id);
  return file ? readProjection(file) : null;
}

export function writePublicProjection(projection) {
  const file = projectionFile(projection.id);
  if (!file) throw new Error("publication_disabled");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(projection, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function removePublicProjection(id) {
  const file = projectionFile(id);
  if (!file || !fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}
