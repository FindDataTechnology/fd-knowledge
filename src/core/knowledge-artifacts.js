// ── Artifact attachments (内容产物附件：文本/PDF/网页/视频的实体存储) ─────────
//
// 知库页面是 markdown 源；宣传物料这类二进制/大文本产物需要**实体**保存与
// 分发，而不是只写一个路径引用。本模块把产物按内容寻址存进
// `<dataDir>/artifacts/<sha256[0:2]>/<sha256>`，页面 frontmatter 的
// `artifacts: [{sha256, name, mime, bytes}]` 就是引用清单。
//
// 契约（与 artifact-ferry spec 同形）：
//   · 交付是引用 + 校验和，接收方按引用拉取（GET /api/knowledge/artifacts/:sha256）；
//   · 读取前重算 sha256，内容与引用不符即 409 —— 引用不是断言，是判据；
//   · audience 继承所属页面：匿名面（public projection）只投影 open 页面的附件，
//     ACL 页面的 sha256 不进入匿名清单；
//   · 单件上限默认 64MiB（KNOWLEDGE_ARTIFACT_MAX_BYTES 覆盖）；仅收白名单 MIME
//     （图片/PDF/音视频/纯文本），HTML 以 `text/plain; charset=utf-8` 分发字节、
//     由调用方沙箱渲染——本服务从不在自己的 origin 里执行产物内容。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

// 允许收录的 MIME（产物第一方白名单；白名单之外的扩展名拒收而不是猜）。
const MIME_BY_EXT = new Map([
  [".pdf", "application/pdf"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".m4a", "audio/mp4"],
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/plain; charset=utf-8"],
  [".csv", "text/plain; charset=utf-8"],
  [".html", "text/plain; charset=utf-8"], // 沙箱渲染：字节原样，绝不回 text/html
  [".json", "application/json; charset=utf-8"],
  // Office 文档（2026-12-17）：宣传物料/交付文档的常见载体。OOXML 是 ZIP 容器，
  // 浏览器只会下载不会在本 origin 渲染，安全模型与 pdf 同级。
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
]);

export function mimeForName(name = "") {
  return MIME_BY_EXT.get(path.extname(String(name)).toLowerCase()) ?? null;
}

export function artifactMaxBytes(env = process.env) {
  const n = Number(env.KNOWLEDGE_ARTIFACT_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_BYTES;
}

export function artifactsRoot(dataDir) {
  return path.join(path.resolve(dataDir), "artifacts");
}

/** 内容寻址路径；sha256 必须是 64 位小写 hex（否则 null，防路径注入）。 */
function blobPathFor(root, sha256) {
  const hex = String(sha256 ?? "");
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  return path.join(root, hex.slice(0, 2), hex);
}

export function storeArtifact({ dataDir, name, bytes, mime = null, maxBytes = artifactMaxBytes(), exists = fs.existsSync }) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, code: "artifact_empty" };
  if (bytes.length > maxBytes) return { ok: false, code: "artifact_too_large", bytes: bytes.length, maxBytes };
  const mimeResolved = mime ?? mimeForName(name);
  if (!mimeResolved) return { ok: false, code: "artifact_type_not_allowed", name: String(name ?? "") };
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const root = artifactsRoot(dataDir);
  const target = blobPathFor(root, sha256);
  if (!target) return { ok: false, code: "artifact_bad_hash" };
  if (!exists(target)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, target);
  }
  return {
    ok: true,
    ref: { sha256, name: String(name ?? sha256.slice(0, 12)), mime: mimeResolved, bytes: bytes.length },
  };
}

/** 按引用读取：重算校验和，内容与引用不符即拒绝（引用是判据不是断言）。 */
export function readArtifact({ dataDir, sha256, readFile = fs.readFileSync, exists = fs.existsSync }) {
  const target = blobPathFor(artifactsRoot(dataDir), sha256);
  if (!target) return { ok: false, code: "artifact_bad_hash" };
  if (!exists(target)) return { ok: false, code: "artifact_not_found" };
  const bytes = readFile(target);
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) return { ok: false, code: "artifact_corrupt", expected: sha256, actual };
  return { ok: true, bytes };
}

/**
 * 页面发布到 shared 面时，正文里的 `](artifacts/…)` 之外，产物引用随
 * frontmatter.artifacts 走页面本身（markdown 是单一真源），shared 页面保留
 * 引用清单；匿名投影（publicProjection）的附件面只列 open 页面的引用——
 * 该函数供发布侧把「哪些 sha 可以匿名下载」算出来。
 */
export function artifactRefsOf(frontmatter = {}) {
  const list = Array.isArray(frontmatter?.artifacts) ? frontmatter.artifacts : [];
  return list
    .filter((a) => a && typeof a === "object" && typeof a.sha256 === "string" && /^[0-9a-f]{64}$/.test(a.sha256))
    .map((a) => ({
      sha256: a.sha256,
      name: typeof a.name === "string" && a.name ? a.name : a.sha256.slice(0, 12),
      mime: typeof a.mime === "string" && a.mime ? a.mime : "application/octet-stream",
      bytes: Number.isFinite(a.bytes) ? a.bytes : null,
    }));
}
