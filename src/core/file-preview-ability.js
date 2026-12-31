// File preview Ability (file-preview/1) provider.
//
// A file is described by name and/or MIME; the provider returns a stable
// preview plan. It deliberately does NOT read, store, or proxy file bytes and
// does not know about any product's auth/storage model — callers keep serving
// their own bytes and render according to plan.kind. Knowledge (`fd-knowledge`)
// is the reference provider; 知库、壹座、FACET 与 Packs 都通过同一契约消费。

export const FILE_PREVIEW_ABILITY_ID = "file-preview";
export const FILE_PREVIEW_ABILITY_VERSION = "1.0.0";
export const FILE_PREVIEW_ABILITY_SCHEMA = "file-preview-ability/1";
export const FILE_PREVIEW_PLAN_SCHEMA = "file-preview-plan/1";

export const FILE_PREVIEW_KINDS = Object.freeze([
  "video",
  "image",
  "audio",
  "pdf",
  "markdown",
  "text",
  "csv",
  "html",
  "docx",
  "none",
]);

const RENDERER_BY_KIND = Object.freeze({
  video: "video",
  image: "img",
  audio: "audio",
  pdf: "pdf",
  markdown: "markdown",
  text: "text",
  csv: "csv",
  html: "html",
  docx: "docx",
  none: "download",
});

// Extension → kind. Kept as the fallback when MIME is absent/opaque, and the
// primary rule for formats whose stored MIME is deliberately generic (e.g.
// fd-knowledge stores .html as text/plain so it can never execute in-origin).
const EXT_KINDS = Object.freeze({
  mp4: "video", m4v: "video", webm: "video", mov: "video", ogv: "video", avi: "video", mkv: "video",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", bmp: "image", svg: "image", ico: "image", avif: "image",
  mp3: "audio", wav: "audio", ogg: "audio", m4a: "audio", aac: "audio", flac: "audio", opus: "audio",
  pdf: "pdf",
  md: "markdown", markdown: "markdown",
  csv: "csv", tsv: "csv",
  html: "html", htm: "html",
  docx: "docx",
  txt: "text", log: "text", json: "text", yaml: "text", yml: "text", xml: "text",
});

function normalizeName(name) {
  return typeof name === "string" ? name.trim() : "";
}

function normalizeMime(mime) {
  if (typeof mime !== "string") return "";
  return mime.split(";")[0].trim().toLowerCase();
}

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(normalizeName(name));
  return m ? m[1].toLowerCase() : "";
}

function kindFromMime(mime) {
  if (!mime) return null;
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/csv" || mime === "application/csv") return "csv";
  if (mime === "text/markdown" || mime === "text/x-markdown") return "markdown";
  if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (mime === "text/plain" || mime === "application/json" || mime === "text/json") return "text";
  return null;
}

/**
 * Resolve a file description into a `file-preview-plan/1` object.
 * Pure, deterministic, no IO.
 */
export function resolvePreviewPlan(input = {}) {
  const name = normalizeName(input?.name);
  const mime = normalizeMime(input?.mime);
  const ext = extOf(name);

  let kind = null;
  let confidence = "fallback";
  let reason = "no matching MIME or extension";

  // MIME first, except when the stored MIME is a deliberately inert generic
  // type (text/plain) and the filename names a richer but unsafe format: a
  // .html/.md stored as text/plain is plain text, never an executable preview.
  const mimeKind = kindFromMime(mime);
  const extKind = EXT_KINDS[ext] || null;
  if (mimeKind) {
    if (mime === "text/plain" && extKind && extKind !== "text") {
      kind = "text";
      confidence = "mime";
      reason = `generic ${mime} for .${ext} serves as plain text`;
    } else {
      kind = mimeKind;
      confidence = "mime";
      reason = `mime ${mime}`;
    }
  } else if (extKind) {
    kind = extKind;
    confidence = "extension";
    reason = `extension .${ext}`;
  } else {
    kind = "none";
  }

  const renderer = RENDERER_BY_KIND[kind] || "download";
  return {
    schema: FILE_PREVIEW_PLAN_SCHEMA,
    ability: { id: FILE_PREVIEW_ABILITY_ID, version: FILE_PREVIEW_ABILITY_VERSION },
    input: { name, mime: mime || null },
    kind,
    renderer,
    sandboxed: kind === "html" || kind === "docx",
    requiresRange: kind === "video" || kind === "audio",
    actions: ["download"],
    confidence,
    reason,
  };
}

/** Stable descriptor returned by GET /api/file-preview/ability. */
export function filePreviewAbilityDescriptor() {
  return {
    schema: FILE_PREVIEW_ABILITY_SCHEMA,
    ability: {
      id: FILE_PREVIEW_ABILITY_ID,
      version: FILE_PREVIEW_ABILITY_VERSION,
      name: "文件预览（File Preview）",
      owner: "finddata/fd-knowledge",
    },
    planSchema: FILE_PREVIEW_PLAN_SCHEMA,
    provider: {
      name: "fd-knowledge",
      endpoints: {
        descriptor: "/api/file-preview/ability",
        plan: "/api/file-preview/plan",
      },
    },
    kinds: [...FILE_PREVIEW_KINDS],
    renderers: [...new Set(Object.values(RENDERER_BY_KIND))],
    boundary:
      "只解析预览计划（kind/renderer/安全标记），不存储/不读取/不代理文件字节；文件 URL、鉴权与字节服务仍由调用方负责。",
  };
}
