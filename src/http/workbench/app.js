import { knowledge, artifactUrl } from "./api.js";
import { renderMarkdown, extractLinks, escapeHtml as esc, escapeAttr as escAttr } from "./markdown.js";

// ── DOM / formatting helpers ────────────────────────────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function fmtDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function fmtDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function timeAgo(value) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return String(value);
  const diff = Date.now() - ms;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return fmtDate(value);
}
function fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function prettyJson(obj) {
  try {
    return JSON.stringify(obj, null, 2);
  } catch {
    return String(obj);
  }
}
function splitCsv(text) {
  return String(text || "")
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function truncate(s, n = 28) {
  const str = String(s ?? "");
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}
function plainExcerpt(md, max = 240) {
  const text = String(md || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/[*_`~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(text, max);
}
function safeIdFromRel(rel) {
  if (!rel) return null;
  const noMd = String(rel).replace(/\.md$/i, "");
  const candidates = [noMd, noMd.replace(/^concepts\//, ""), noMd.replace(/^knowledge\//, "")];
  const found = state.pages.find((p) => candidates.includes(p.id));
  return found ? found.id : null;
}

// ── State ───────────────────────────────────────────────────────────────────
const ROUTES = {
  overview: { label: "总览" },
  pages: { label: "知识页" },
  review: { label: "审核与维护" },
  graph: { label: "知识图谱" },
  health: { label: "健康与索引" },
  feeds: { label: "访问 Feed" },
  public: { label: "公开只读" },
  transfer: { label: "导入导出" },
};

const state = {
  route: null,
  params: {},
  currentHash: "",
  pages: [],
  types: [],
  health: null,
  metrics: null,
  queue: [],
  stale: [],
  coreOk: false,
  coreError: null,
  coreLoading: true,
  // pages view
  filters: { q: "", trust: "all", status: "all", type: "all", staleOnly: false },
  selectedIds: new Set(),
  collapsedSpaces: new Set(),
  selectedId: null,
  selectedPage: null,
  draft: null,
  originalDraft: null,
  dirty: false,
  pageLoading: false,
  pageError: null,
  editorMode: "split",
  computeLatest: null,
  // sha256 → file-preview-plan/1 returned by the file-preview Ability.
  previewPlans: {},
  // graph
  graph: null,
  graphLayout: null,
  graphVb: { x: 0, y: 0, w: 1000, h: 640 },
  graphError: null,
  // health
  digest: null,
  computations: null,
  computationLatest: {},
  healthExtrasError: null,
  healthFilter: "all",
  mapResult: null,
  // feeds
  feeds: null,
  feedsError: null,
  feedsLoaded: false,
  // public
  publicHealth: null,
  publicPages: null,
  publicError: null,
  // transfer
  transferReport: null,
  // search
  searchHits: [],
  searchQuery: "",
  searchOpen: false,
  publicCount: 0,
};

const FALLBACK_TYPES = [
  "Tutorial",
  "Howto",
  "Reference",
  "Explanation",
  "Decision",
  "Note",
  "MOC",
  "Runbook",
  "Index",
  "Attested Computation",
  "Source",
];

// ── Toasts / Modal ──────────────────────────────────────────────────────────
function toast(message, type = "info", ms = 3600) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `<div class="toast-body">${esc(message)}</div><button class="toast-close" aria-label="关闭">×</button>`;
  const remove = () => el.remove();
  el.querySelector(".toast-close").addEventListener("click", remove);
  box.appendChild(el);
  if (ms > 0) setTimeout(remove, ms);
}
function friendlyError(err) {
  const msg = err?.message || String(err);
  const map = {
    sharing_disabled: "服务端未配置共享目录（KNOWLEDGE_SHARED_DIR），无法发布到共享。",
    publication_disabled: "服务端未配置公开快照目录（KNOWLEDGE_PUBLIC_DIR），无法发布公开只读页。",
    knowledge_index_not_ready: "知识索引尚未就绪，请稍候重试或先执行重新索引。",
    "authentication required": "当前服务端要求登录身份，无法完成该操作。",
    "only feed owner can manage": "只有该 Feed 的创建者可以管理。",
  };
  return map[msg] || msg;
}
function toastError(err) {
  toast(friendlyError(err), "error", 5200);
}

let activeModalClose = null;
function closeModal() {
  const root = $("#modal-root");
  if (root.classList.contains("hidden")) return;
  root.classList.add("hidden");
  root.innerHTML = "";
  const cb = activeModalClose;
  activeModalClose = null;
  if (cb) cb();
}
function showModal({ title, subtitle = "", body = "", footer = "", wide = false, onMount = null }) {
  closeModal();
  const root = $("#modal-root");
  root.innerHTML = `
    <div class="modal-overlay" data-modal-overlay></div>
    <div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${escAttr(title)}">
      <div class="modal-head">
        <div>
          <h2 class="modal-title">${esc(title)}</h2>
          ${subtitle ? `<div class="modal-sub">${esc(subtitle)}</div>` : ""}
        </div>
        <button class="icon-btn small" data-modal-close aria-label="关闭" title="关闭">✕</button>
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ""}
    </div>`;
  root.classList.remove("hidden");
  root.querySelector("[data-modal-overlay]").addEventListener("click", closeModal);
  const modal = root.querySelector(".modal");
  modal.addEventListener("click", (e) => {
    if (e.target.closest("[data-modal-close]")) closeModal();
  });
  if (onMount) onMount(modal);
  const first = modal.querySelector("input:not([type=hidden]):not([disabled]), select, textarea");
  if (first) setTimeout(() => first.focus(), 30);
  return modal;
}
function confirmDialog({ title, message, confirmLabel = "确认", cancelLabel = "取消", danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      activeModalClose = null;
      closeModal();
      resolve(value);
    };
    const modal = showModal({
      title,
      body: `<p style="margin:0;color:var(--ink-soft);line-height:1.75">${esc(message)}</p>`,
      footer: `<button class="btn ghost" data-modal-close>${esc(cancelLabel)}</button>
               <button class="btn ${danger ? "danger" : "primary"}" id="confirm-ok">${esc(confirmLabel)}</button>`,
    });
    activeModalClose = () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    };
    modal.querySelector("#confirm-ok").addEventListener("click", () => settle(true));
  });
}

// ── Badges / common bits ────────────────────────────────────────────────────
function trustLabel(trust) {
  return { "human-reviewed": "人审", "machine-confirmed": "机审", unverified: "未审" }[trust] || "未审";
}
function trustBadge(trust) {
  const t = trust || "unverified";
  return `<span class="badge trust-${escAttr(t)}"><span class="badge-dot"></span>${trustLabel(t)}</span>`;
}
function statusLabel(status) {
  return { draft: "草稿", stable: "稳定", deprecated: "弃用" }[status] || status || "草稿";
}
function statusBadge(status) {
  const s = status || "draft";
  return `<span class="badge status-${escAttr(s)}">${esc(statusLabel(s))}</span>`;
}
function pageBadges(p) {
  return [
    trustBadge(p.trust),
    statusBadge(p.status),
    p.stale ? `<span class="badge stale">已过期</span>` : "",
    p.scope === "team" ? `<span class="badge scope-team">共享</span>` : "",
  ].join("");
}
function pageHead({ eyebrow = "", title, sub = "", actions = "" }) {
  return `
    <div class="page-head">
      <div class="page-head-main">
        ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ""}
        <h1 class="page-title">${esc(title)}</h1>
        ${sub ? `<p class="page-sub">${sub}</p>` : ""}
      </div>
      ${actions ? `<div class="page-head-actions">${actions}</div>` : ""}
    </div>`;
}
function setCrumb(label) {
  const el = $("#crumb-page");
  if (el) el.textContent = label;
}
function pageTime(p) {
  const values = [p.verifiedAt, p.generatedAt].map((v) => Date.parse(v || 0) || 0);
  return Math.max(...values, 0);
}
function resolveLink(raw) {
  const id = String(raw || "").replace(/^\.?\//, "").replace(/\.md$/i, "");
  const found = state.pages.find((p) => p.id === id);
  if (found) return { exists: true, id, title: found.title };
  if (state.selectedPage && state.selectedPage.id === id) {
    return { exists: true, id, title: state.selectedPage.title };
  }
  return { exists: false, id, title: id };
}

// ── Theme / sidebar / chrome ────────────────────────────────────────────────
function initTheme() {
  let theme = "dark";
  try {
    theme = localStorage.getItem("fd-knowledge-theme") || "dark";
  } catch { /* ignore */ }
  document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("fd-knowledge-theme", next);
  } catch { /* ignore */ }
}
function initSidebar() {
  try {
    if (localStorage.getItem("fd-knowledge-sidebar") === "collapsed") {
      $("#app-shell").classList.add("sidebar-collapsed");
    }
  } catch { /* ignore */ }
}
function toggleSidebar() {
  const shell = $("#app-shell");
  const collapsed = shell.classList.toggle("sidebar-collapsed");
  try {
    localStorage.setItem("fd-knowledge-sidebar", collapsed ? "collapsed" : "expanded");
  } catch { /* ignore */ }
}
function toggleMobileSidebar(force) {
  const shell = $("#app-shell");
  const open = force !== undefined ? force : !shell.classList.contains("sidebar-open");
  shell.classList.toggle("sidebar-open", open);
}
function closeMobileSidebar() {
  $("#app-shell").classList.remove("sidebar-open");
}
function updateNav() {
  $$(".nav-item").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === state.route);
  });
}
function updateChrome() {
  const pages = state.pages || [];
  const health = state.health;
  const pageCount = $("#nav-count-pages");
  if (pageCount) pageCount.textContent = String(pages.length);
  const reviewCount = (state.queue?.length || 0) + (state.stale?.length || 0);
  const reviewEl = $("#nav-count-review");
  if (reviewEl) {
    reviewEl.textContent = String(reviewCount);
    reviewEl.classList.toggle("hidden", reviewCount === 0);
  }
  const publicEl = $("#nav-count-public");
  if (publicEl) {
    publicEl.textContent = String(state.publicCount || 0);
    publicEl.classList.toggle("hidden", !state.publicCount);
  }
  const healthDot = $("#nav-health-dot");
  if (healthDot) {
    healthDot.className = "nav-dot";
    if (health) {
      if (health.errorCount > 0 || !health.indexReady) healthDot.classList.add(health.errorCount > 0 ? "error" : "warn");
      else if (health.warningCount > 0 || health.indexStale) healthDot.classList.add("warn");
      else healthDot.classList.add("ok");
    }
  }
  const statusEl = $("#service-status");
  if (statusEl) {
    const dot = $(".status-dot", statusEl) || statusEl.querySelector(".status-dot");
    const text = $(".foot-text", statusEl);
    let cls = "status-dot";
    let label = "正在连接知库…";
    if (state.coreOk) {
      cls += " ok";
      label = `知库已连接 · ${pages.length} 页`;
      if (health && !health.indexReady) label = "知库已连接 · 索引未就绪";
    } else if (state.coreError) {
      cls += " error";
      label = "知库连接异常";
    } else if (!state.coreLoading) {
      cls += " warn";
      label = "知库服务异常";
    }
    const dotEl = statusEl.querySelector(".status-dot");
    if (dotEl) dotEl.className = cls;
    if (text) text.textContent = label;
  }
}

// ── Core data load ──────────────────────────────────────────────────────────
let corePromise = null;
async function refreshCore({ silent = false } = {}) {
  if (corePromise) return corePromise;
  state.coreLoading = true;
  if (!silent) updateChrome();
  corePromise = (async () => {
    try {
      const [pagesR, healthR, metricsR, typesR, staleR, queueR] = await Promise.allSettled([
        knowledge.pages(),
        knowledge.health(),
        knowledge.metrics(),
        knowledge.types(),
        knowledge.stale(50),
        knowledge.reviewQueue(50),
      ]);
      const errors = [];
      if (pagesR.status === "fulfilled") {
        state.pages = Array.isArray(pagesR.value?.pages) ? pagesR.value.pages : [];
      } else errors.push(pagesR.reason);
      if (healthR.status === "fulfilled") state.health = healthR.value;
      else errors.push(healthR.reason);
      if (metricsR.status === "fulfilled") state.metrics = metricsR.value;
      if (typesR.status === "fulfilled") {
        const types = typesR.value?.types;
        if (Array.isArray(types) && types.length) state.types = types;
      }
      if (staleR.status === "fulfilled") {
        state.stale = Array.isArray(staleR.value?.stale) ? staleR.value.stale : [];
      }
      if (queueR.status === "fulfilled") {
        state.queue = Array.isArray(queueR.value?.proposals) ? queueR.value.proposals : [];
      }
      state.coreOk = pagesR.status === "fulfilled" && healthR.status === "fulfilled";
      state.coreError = state.coreOk ? null : errors[0] || new Error("无法连接知库服务");
      if (!state.types.length) state.types = [...FALLBACK_TYPES];
    } finally {
      state.coreLoading = false;
      corePromise = null;
      updateChrome();
    }
  })();
  return corePromise;
}

// ── Routing ─────────────────────────────────────────────────────────────────
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart = ""] = raw.split("?");
  const seg = pathPart.split("/").filter(Boolean);
  const route = seg[0] || "overview";
  const params = {};
  const qs = new URLSearchParams(queryPart);
  for (const [k, v] of qs.entries()) params[k] = v;
  return { route, params, rest: seg.slice(1) };
}
function navigate(route, params = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, v);
  }
  const qs = q.toString();
  const hash = `#/${route}${qs ? `?${qs}` : ""}`;
  if (location.hash === hash) {
    applyRoute(parseHash());
  } else {
    location.hash = hash;
  }
}

let restoringHash = false;
async function onHashChange() {
  if (restoringHash) return;
  const next = parseHash();
  if (!ROUTES[next.route]) {
    location.hash = "#/overview";
    return;
  }
  const nextPageId = next.route === "pages" ? next.params.page || null : null;
  const sameEditor = next.route === "pages" && nextPageId && nextPageId === state.selectedId;
  if (state.dirty && !sameEditor) {
    const ok = await confirmDialog({
      title: "放弃未保存的修改？",
      message: "当前知识页有尚未保存的修改，离开后这些修改将丢失。",
      confirmLabel: "放弃并离开",
      danger: true,
    });
    if (!ok) {
      restoringHash = true;
      try {
        history.replaceState(null, "", state.currentHash || "#/overview");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      } finally {
        setTimeout(() => {
          restoringHash = false;
        }, 0);
      }
      return;
    }
    state.dirty = false;
  }
  await applyRoute(next);
}

async function applyRoute(next) {
  if (!ROUTES[next.route]) return;
  state.route = next.route;
  state.params = next.params;
  state.currentHash = location.hash || "#/overview";
  updateNav();
  closeSearch();
  closeMobileSidebar();
  window.scrollTo(0, 0);

  if (next.route === "pages") {
    const pageId = next.params.page || null;
    if (pageId) {
      if (state.selectedId !== pageId || !state.selectedPage) {
        await loadPageIntoState(pageId);
      }
      setCrumb(state.selectedPage?.title || "知识页");
      renderPagesView();
    } else {
      clearPageState();
      setCrumb("知识页");
      renderPagesView();
    }
    return;
  }

  clearPageState();
  if (next.route === "overview") {
    setCrumb("总览");
    renderOverviewView();
  } else if (next.route === "review") {
    setCrumb("审核与维护");
    renderReviewView();
  } else if (next.route === "graph") {
    setCrumb("知识图谱");
    await showGraphView();
  } else if (next.route === "health") {
    setCrumb("健康与索引");
    await showHealthView();
  } else if (next.route === "feeds") {
    setCrumb("访问 Feed");
    await showFeedsView();
  } else if (next.route === "public") {
    setCrumb("公开只读");
    await showPublicView();
  } else if (next.route === "transfer") {
    setCrumb("导入导出");
    showTransferView();
  }
}

async function reloadCurrentRoute() {
  if (state.route === "pages") {
    if (state.selectedId && !state.dirty) await loadPageIntoState(state.selectedId);
    renderPagesView();
  } else {
    await applyRoute(parseHash());
  }
}

// ── Page editor state ───────────────────────────────────────────────────────
function draftFromPage(page) {
  const fm = page.frontmatter || {};
  let tags = page.tags ?? fm.tags ?? [];
  if (!Array.isArray(tags)) tags = typeof tags === "string" ? splitCsv(tags) : [];
  return {
    title: page.title || "",
    description: page.description || "",
    type: page.type || "Note",
    status: page.status || "draft",
    body: page.body || "",
    stale_after: fm.stale_after || "",
    superseded_by: fm.superseded_by || page.supersededBy || "",
    audience: fm.audience || page.audience || "",
    tagsText: tags.join(", "),
    computation: typeof fm.computation === "string" ? fm.computation : fm.computation ? JSON.stringify(fm.computation) : "",
    runtime: fm.runtime || "",
  };
}
function cloneDraft(d) {
  return { ...d };
}
const DRAFT_KEYS = [
  "title",
  "description",
  "type",
  "status",
  "body",
  "stale_after",
  "superseded_by",
  "audience",
  "tagsText",
  "computation",
  "runtime",
];
function applyPageResponse(page) {
  state.selectedPage = page;
  state.selectedId = page.id;
  state.draft = draftFromPage(page);
  state.originalDraft = cloneDraft(state.draft);
  state.dirty = false;
  state.pageError = null;
}
function clearPageState() {
  state.selectedId = null;
  state.selectedPage = null;
  state.draft = null;
  state.originalDraft = null;
  state.dirty = false;
  state.pageLoading = false;
  state.pageError = null;
  state.computeLatest = null;
  state.previewPlans = {};
}

// Preview kinds come from the file-preview Ability (GET /api/file-preview/plan),
// never from inline MIME prefix checks in the workbench. Missing/unavailable
// plans simply leave that attachment out of the preview gallery (download-only
// fallback remains in the attachment list below).
async function loadPreviewPlansFor(page) {
  const artifacts = normalizeArtifacts(page?.frontmatter?.artifacts ?? page?.artifacts);
  if (!artifacts.length) {
    state.previewPlans = {};
    return;
  }
  const entries = await Promise.all(
    artifacts.map(async (a) => {
      const name = a.name || a.sha256;
      try {
        const res = await knowledge.filePreviewPlan(name, a.mime || "");
        return [a.sha256, res?.plan || null];
      } catch {
        return [a.sha256, null];
      }
    }),
  );
  if (state.selectedId !== page.id) return;
  state.previewPlans = Object.fromEntries(entries.filter(([, plan]) => plan));
}
function updateDirtyDom() {
  const d = state.draft;
  const o = state.originalDraft;
  const dirty = Boolean(d && o && DRAFT_KEYS.some((k) => String(d[k] ?? "") !== String(o[k] ?? "")));
  state.dirty = dirty;
  const btn = $('[data-action="save-page"]');
  if (btn) btn.disabled = !dirty;
  const ind = $("#unsaved-indicator");
  if (ind) ind.classList.toggle("hidden", !dirty);
}
async function loadComputeLatest(id) {
  try {
    const res = await knowledge.computeLatest(id);
    if (state.selectedId !== id) return;
    state.computeLatest = res?.latest || null;
  } catch {
    if (state.selectedId === id) state.computeLatest = null;
  }
  const panel = $("#compute-panel");
  if (panel) panel.outerHTML = renderComputePanel();
}
async function loadPageIntoState(id) {
  clearPageState();
  state.selectedId = id;
  state.pageLoading = true;
  if (state.route === "pages") renderPagesView();
  try {
    const res = await knowledge.page(id);
    if (state.selectedId !== id) return;
    applyPageResponse(res.page);
    await loadPreviewPlansFor(res.page);
    if (state.selectedId !== id) return;
    setCrumb(res.page.title || res.page.id);
    state.pageLoading = false;
    if (res.page.frontmatter?.computation) void loadComputeLatest(id);
  } catch (err) {
    if (state.selectedId !== id) return;
    state.pageError = err;
    state.pageLoading = false;
  }
  if (state.route === "pages") renderPagesView();
}
async function ensureSaved() {
  if (!state.dirty) return true;
  const ok = await confirmDialog({
    title: "保存当前修改？",
    message: "继续操作前需要先保存当前知识页的修改。",
    confirmLabel: "保存并继续",
  });
  if (!ok) return false;
  await saveDraft();
  return !state.dirty;
}
async function saveDraft() {
  if (!state.selectedId || !state.draft) return;
  const id = state.selectedId;
  const d = state.draft;
  const title = d.title.trim();
  if (!title) {
    toast("标题不能为空", "error");
    const input = $(".editor-title-input");
    if (input) input.focus();
    return;
  }
  const body = {
    type: d.type || "Note",
    title,
    description: d.description || "",
    body: d.body || "",
    status: d.status || "draft",
    stale_after: d.stale_after || "",
    superseded_by: d.superseded_by || "",
    audience: d.audience || "",
    tags: splitCsv(d.tagsText),
    computation: d.computation || "",
    runtime: d.runtime || "",
  };
  const res = await knowledge.updatePage(id, body);
  if (state.selectedId !== id) return;
  applyPageResponse(res.page);
  await refreshCore({ silent: true });
  if (res.page.frontmatter?.computation) await loadComputeLatest(id);
  else state.computeLatest = null;
  renderPagesView();
  toast("已保存", "success");
}

async function refreshPageAndCore(id) {
  await refreshCore({ silent: true });
  if (state.route !== "pages" || state.selectedId !== id) return;
  try {
    const res = await knowledge.page(id);
    applyPageResponse(res.page);
    await loadPreviewPlansFor(res.page);
    if (res.page.frontmatter?.computation) await loadComputeLatest(id);
    else state.computeLatest = null;
  } catch (err) {
    if (err?.status === 404) {
      clearPageState();
      navigate("pages");
      return;
    }
    throw err;
  }
  setCrumb(state.selectedPage?.title || id);
  renderPagesView();
}

function requestOpenPage(id) {
  if (!id) return;
  if (state.route === "pages" && state.selectedId === id) return;
  if (state.dirty) {
    confirmDialog({
      title: "放弃未保存的修改？",
      message: "当前知识页有尚未保存的修改，打开其他页面将丢失这些修改。",
      confirmLabel: "放弃并打开",
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      state.dirty = false;
      navigate("pages", { page: id });
    });
    return;
  }
  navigate("pages", { page: id });
}

// ── Overview ────────────────────────────────────────────────────────────────
function renderOverviewView() {
  const pages = state.pages || [];
  const actions = `<button class="btn primary" data-action="new-page">+ 新建知识页</button>`;
  if (!state.coreOk && !pages.length) {
    $("#view").innerHTML =
      pageHead({ eyebrow: "OVERVIEW", title: "总览", sub: "连接知库服务失败。", actions }) +
      `<div class="card"><div class="empty-state">
        <div class="empty-icon"><svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7" fill="none"/></svg></div>
        <h2>暂时无法读取知库数据</h2>
        <p>${esc(friendlyError(state.coreError))}</p>
        <div class="empty-actions"><button class="btn primary" data-action="refresh-all">重试</button></div>
      </div></div>`;
    return;
  }
  if (!pages.length) {
    $("#view").innerHTML =
      pageHead({
        eyebrow: "OVERVIEW",
        title: "欢迎使用知库管理台",
        sub: "当前知识库还没有内容。你可以直接新建知识页，或从已有 bundle 导入。",
        actions,
      }) +
      `<div class="card onboard-card">
        <div>
          <h2 class="onboard-title">从第一张知识页开始</h2>
          <p class="onboard-desc">知库把可复用知识组织为 Markdown 概念页，围绕它们提供人审与机审、全文检索、访问 Feed、公开只读快照、计算证明与知识图谱。</p>
          <div class="onboard-steps">
            <div class="onboard-step"><span class="num">1</span><div><strong>新建或导入知识页</strong><span>支持自定义 space 目录，正文即 Markdown，可带标签、过期时间与链接。</span></div></div>
            <div class="onboard-step"><span class="num">2</span><div><strong>审核并建立信任</strong><span>人审通过后页面进入 <code>human-reviewed</code> 信任档，可被默认 Feed 与公开视图消费。</span></div></div>
            <div class="onboard-step"><span class="num">3</span><div><strong>按范围对外提供</strong><span>用 Feed 切片限制类型、标签、space 和最低信任档；需要匿名阅读时再显式发布公开快照。</span></div></div>
            <div class="onboard-step"><span class="num">4</span><div><strong>持续维护健康度</strong><span>关注诊断、过期内容、审核队列与维护摘要，保持知识库可检索、可追溯。</span></div></div>
          </div>
          <div class="empty-actions" style="justify-content:flex-start">
            <button class="btn primary" data-action="new-page">+ 新建第一个知识页</button>
            <a class="btn ghost" href="#/transfer">导入已有 bundle</a>
            <a class="btn ghost" href="#/health">查看健康状态</a>
          </div>
        </div>
        <div class="panel-card">
          <h4 class="section-title">当前服务</h4>
          <div class="row-between" style="padding:5px 0"><span class="muted">知识页</span><strong>0</strong></div>
          <div class="row-between" style="padding:5px 0"><span class="muted">索引状态</span>${state.health?.indexReady ? `<span class="badge green">已就绪</span>` : `<span class="badge amber">未就绪</span>`}</div>
          <div class="row-between" style="padding:5px 0"><span class="muted">健康诊断</span><span>${state.health ? `${state.health.errorCount} 错误 / ${state.health.warningCount} 警告` : "—"}</span></div>
          <div class="row-between" style="padding:5px 0"><span class="muted">审核队列</span><span>${(state.queue || []).length} 条提名</span></div>
          <div class="divider"></div>
          <p class="muted small" style="margin:0;line-height:1.65">界面所有操作都直接调用知库 REST API，所见即服务端 bundle 的真实状态。</p>
        </div>
      </div>`;
    return;
  }

  const human = pages.filter((p) => p.trust === "human-reviewed").length;
  const machine = pages.filter((p) => p.trust === "machine-confirmed").length;
  const unverified = pages.length - human - machine;
  const staleCount = pages.filter((p) => p.stale).length;
  const queue = state.queue || [];
  const stale = state.stale || [];
  const diags = state.health?.diagnostics || [];
  const diagErrors = diags.filter((d) => d.severity === "error");
  const diagWarnings = diags.filter((d) => d.severity === "warning");
  const health = state.health || {};
  const total = pages.length || 1;
  const p1 = (human / total) * 100;
  const p2 = ((human + machine) / total) * 100;

  const statusCounts = { draft: 0, stable: 0, deprecated: 0 };
  pages.forEach((p) => {
    const s = p.status in statusCounts ? p.status : "draft";
    statusCounts[s] += 1;
  });
  const recent = [...pages].sort((a, b) => pageTime(b) - pageTime(a)).slice(0, 7);

  const attQueue = queue.slice(0, 4);
  const attStale = stale.slice(0, 4);
  const attDiag = [...diagErrors, ...diagWarnings].slice(0, 4);

  const attentionHtml = [];
  if (attQueue.length) {
    attentionHtml.push(`<div class="attention-section">
      <div class="attention-label"><span>审核队列 · 等待确认的提名</span><a href="#/review">查看全部 ${queue.length} →</a></div>
      ${attQueue
        .map(
          (q) => `<button class="attention-item info" data-action="open-page" data-id="${escAttr(q.conceptId)}">
            <span class="att-icon"></span>
            <span class="att-main"><span class="att-title">${esc(q.title || q.conceptId)}</span><span class="att-sub">${esc(q.reason || q.conceptId)} · 被使用 ${q.hitCount ?? 0} 次</span></span>
            ${trustBadge(q.trust)}
          </button>`,
        )
        .join("")}
    </div>`);
  }
  if (attStale.length) {
    attentionHtml.push(`<div class="attention-section">
      <div class="attention-label"><span>已过期页面</span><a href="#/review">查看全部 ${stale.length} →</a></div>
      ${attStale
        .map(
          (s) => `<button class="attention-item" data-action="open-page" data-id="${escAttr(s.id)}">
            <span class="att-icon"></span>
            <span class="att-main"><span class="att-title">${esc(s.title || s.id)}</span><span class="att-sub">过期 ${s.overdue_days ?? "?"} 天 · ${esc(s.id)}</span></span>
            <span class="badge amber">需复核</span>
          </button>`,
        )
        .join("")}
    </div>`);
  }
  if (attDiag.length) {
    attentionHtml.push(`<div class="attention-section">
      <div class="attention-label"><span>健康诊断</span><a href="#/health">查看全部 ${diags.length} →</a></div>
      ${attDiag
        .map((d) => {
          const pid = safeIdFromRel(d.rel);
          const body = `<span class="att-icon"></span>
            <span class="att-main"><span class="att-title">${esc(d.message)}</span><span class="att-sub">${esc(d.ruleId)} · ${esc(d.rel)}</span></span>
            <span class="badge ${d.severity === "error" ? "red" : "amber"}">${d.severity === "error" ? "错误" : "警告"}</span>`;
          return pid
            ? `<button class="attention-item ${d.severity === "error" ? "error" : ""}" data-action="open-page" data-id="${escAttr(pid)}">${body}</button>`
            : `<div class="attention-item ${d.severity === "error" ? "error" : ""}">${body}</div>`;
        })
        .join("")}
    </div>`);
  }
  if (!attentionHtml.length) {
    attentionHtml.push(`<div class="empty-state" style="padding:26px 12px">
      <div class="empty-icon" style="background:var(--green-soft);border-color:var(--green-line);color:var(--green)"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <h3>一切都干净</h3><p>暂无待审核提名、过期页面或诊断告警。</p>
    </div>`);
  }

  const maxStatus = Math.max(1, ...Object.values(statusCounts));
  const statCard = (label, value, meta, tone = "") => `
    <div class="card stat-card ${tone}">
      <div class="stat-label">${label}</div>
      <div class="stat-value">${value}</div>
      <div class="stat-meta">${meta}</div>
    </div>`;

  $("#view").innerHTML =
    pageHead({
      eyebrow: "OVERVIEW",
      title: "知库总览",
      sub: "知识页的信任状态、审核负担与健康度一目了然。所有数字来自当前 bundle 的实时读数。",
      actions: `<span class="badge ${health.indexReady ? "green" : "amber"}">${health.indexReady ? "索引已就绪" : "索引未就绪"}</span>
                <span class="badge">${pages.length} 个概念页</span>
                <button class="btn primary" data-action="new-page">+ 新建知识页</button>`,
    }) +
    `<div class="stats-grid">
      ${statCard("知识页总数", pages.length, `<span>${Object.keys({ ...pages.reduce((a, p) => ({ ...a, [spaceOf(p.id)]: 1 }), {}) }).length} 个 space</span>`)}
      ${statCard("已人审", human, `<span class="up">${pages.length ? Math.round((human / pages.length) * 100) : 0}%</span> <span>占全部页面</span>`, "green")}
      ${statCard("待审核 / 过期", queue.length + stale.length, `<span class="${queue.length + stale.length ? "warn" : ""}">${queue.length} 提名</span> · <span class="${staleCount ? "warn" : ""}">${staleCount} 过期</span>`, "amber")}
      ${statCard("健康诊断", diagErrors.length + diagWarnings.length, diagErrors.length + diagWarnings.length ? `<span class="danger">${diagErrors.length} 错误</span> · <span class="warn">${diagWarnings.length} 警告</span>` : `<span class="up">无告警</span>`, "violet")}
    </div>
    <div class="overview-grid">
      <div class="overview-col">
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">待关注</h3><div class="card-sub">需人工确认的提名、过期内容与诊断</div></div><a class="card-link" href="#/review">审核与维护 →</a></div>
          <div class="card-body">${attentionHtml.join("")}</div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">信任与状态分布</h3><div class="card-sub">信任档决定 Feed 默认可见性</div></div></div>
          <div class="card-body">
            <div class="pulse-grid">
              <div class="donut-wrap">
                <div class="donut" style="--p1:${p1.toFixed(1)}%;--p2:${p2.toFixed(1)}%">
                  <div class="donut-center"><strong>${pages.length}</strong><span>知识页</span></div>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
                <div class="legend">
                  <div class="legend-item"><span class="legend-label"><span class="legend-dot green"></span>人审通过</span><strong>${human}</strong></div>
                  <div class="legend-item"><span class="legend-label"><span class="legend-dot amber"></span>机审确认</span><strong>${machine}</strong></div>
                  <div class="legend-item"><span class="legend-label"><span class="legend-dot grey"></span>未审核</span><strong>${unverified}</strong></div>
                </div>
                <div class="bar-list">
                  <div class="bar-row"><span class="bar-name">稳定 stable</span><span class="bar-track"><span class="bar-fill green" style="width:${(statusCounts.stable / maxStatus) * 100}%"></span></span><span class="bar-num">${statusCounts.stable}</span></div>
                  <div class="bar-row"><span class="bar-name">草稿 draft</span><span class="bar-track"><span class="bar-fill" style="width:${(statusCounts.draft / maxStatus) * 100}%"></span></span><span class="bar-num">${statusCounts.draft}</span></div>
                  <div class="bar-row"><span class="bar-name">弃用</span><span class="bar-track"><span class="bar-fill red" style="width:${(statusCounts.deprecated / maxStatus) * 100}%"></span></span><span class="bar-num">${statusCounts.deprecated}</span></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="overview-col">
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">最近更新</h3><div class="card-sub">按生成 / 审核时间排序</div></div><a class="card-link" href="#/pages">全部知识页 →</a></div>
          <div class="recent-list">
            ${recent
              .map(
                (p) => `<button class="recent-item" data-action="open-page" data-id="${escAttr(p.id)}">
                  <div class="recent-main"><div class="recent-title">${esc(p.title || p.id)}</div><div class="recent-id">${esc(p.id)}</div></div>
                  <div class="recent-meta">${trustBadge(p.trust)}${statusBadge(p.status)}<span class="recent-time">${timeAgo(p.verifiedAt || p.generatedAt)}</span></div>
                </button>`,
              )
              .join("")}
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">快捷入口</h3><div class="card-sub">常用管理动作</div></div></div>
          <div class="card-body" style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <a class="btn ghost" href="#/pages">管理知识页</a>
            <a class="btn ghost" href="#/graph">查看关系图谱</a>
            <a class="btn ghost" href="#/feeds">配置访问 Feed</a>
            <a class="btn ghost" href="#/public">管理公开只读</a>
            <a class="btn ghost" href="#/health">健康与索引</a>
            <a class="btn ghost" href="#/transfer">导入 / 导出 bundle</a>
          </div>
        </div>
      </div>
    </div>`;
}

// ── Pages view ──────────────────────────────────────────────────────────────
function spaceOf(id) {
  const idx = String(id).lastIndexOf("/");
  return idx > 0 ? String(id).slice(0, idx) : "(根目录)";
}
function filteredPages() {
  const { q, trust, status, type, staleOnly } = state.filters;
  const needle = q.trim().toLowerCase();
  return state.pages.filter((p) => {
    if (trust !== "all" && (p.trust || "unverified") !== trust) return false;
    if (status !== "all" && (p.status || "draft") !== status) return false;
    if (type !== "all" && (p.type || "") !== type) return false;
    if (staleOnly && !p.stale) return false;
    if (needle) {
      const hay = [p.id, p.title, p.description, p.type, ...(p.tags || [])].join("\n").toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}
function renderPageListInner() {
  const list = filteredPages();
  if (!state.pages.length) {
    return `<div class="list-empty">还没有知识页。<br /><button class="btn small primary" data-action="new-page" style="margin-top:10px">+ 新建第一个</button></div>`;
  }
  if (!list.length) return `<div class="list-empty">没有符合筛选条件的知识页。</div>`;
  const groups = new Map();
  for (const p of list) {
    const space = spaceOf(p.id);
    if (!groups.has(space)) groups.set(space, []);
    groups.get(space).push(p);
  }
  const spaces = [...groups.keys()].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  return spaces
    .map((space) => {
      const items = groups.get(space).sort((a, b) => (a.title || a.id).localeCompare(b.title || b.id, "zh-Hans-CN"));
      const collapsed = state.collapsedSpaces.has(space);
      return `<div class="space-group">
        <button class="space-head ${collapsed ? "collapsed" : ""}" data-action="toggle-space" data-space="${escAttr(space)}">
          <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span>${esc(space)}</span><span class="space-count">${items.length}</span>
        </button>
        ${
          collapsed
            ? ""
            : items
                .map(
                  (p) => `<div class="page-row ${state.selectedId === p.id ? "selected" : ""}" data-action="open-page" data-id="${escAttr(p.id)}" role="button" tabindex="0">
                    <input class="page-row-check" type="checkbox" data-select-id="${escAttr(p.id)}" aria-label="选择 ${escAttr(p.title || p.id)}" ${state.selectedIds.has(p.id) ? "checked" : ""} />
                    <div class="page-row-main">
                      <div class="page-row-title">${esc(p.title || p.id)}</div>
                      <div class="page-row-id">${esc(p.id)}</div>
                      <div class="page-row-meta">${pageBadges(p)}</div>
                    </div>
                  </div>`,
                )
                .join("")
        }
      </div>`;
    })
    .join("");
}
function renderBulkBar() {
  const bar = $("#bulk-bar");
  if (!bar) return;
  const n = state.selectedIds.size;
  bar.classList.toggle("hidden", n === 0);
  if (n === 0) {
    bar.innerHTML = "";
    return;
  }
  bar.innerHTML = `<span class="bulk-count">已选 ${n} 项</span>
    <div class="bulk-actions">
      <button class="btn tiny" data-action="bulk-review" title="审核通过">审核</button>
      <button class="btn tiny" data-action="bulk-status" data-status="stable">稳定</button>
      <button class="btn tiny" data-action="bulk-status" data-status="draft">草稿</button>
      <button class="btn tiny" data-action="bulk-status" data-status="deprecated">弃用</button>
      <button class="btn tiny" data-action="bulk-tags">标签</button>
      <button class="btn tiny" data-action="bulk-publish">共享</button>
      <button class="btn tiny ghost" data-action="bulk-clear">清空</button>
    </div>`;
}
function renderPageListOnly() {
  const listEl = $("#page-list");
  if (listEl) listEl.innerHTML = renderPageListInner();
  const countEl = $("#list-count");
  if (countEl) countEl.textContent = String(filteredPages().length);
  renderBulkBar();
}
function renderPagesView() {
  const visible = filteredPages().length;
  const typeOptions = [...new Set([...(state.types || FALLBACK_TYPES), ...state.pages.map((p) => p.type).filter(Boolean)])];
  const selectedPage = state.selectedPage;
  $("#view").innerHTML =
    pageHead({
      eyebrow: "PAGES",
      title: "知识页",
      sub: "按 space 组织、筛选与批量维护知识页；选中一页即可编辑正文、元数据、链接、附件与计算证明。",
      actions: `<button class="btn primary" data-action="new-page">+ 新建知识页</button>`,
    }) +
    `<div class="pages-layout">
      <section class="card page-list-panel">
        <div class="panel-head">
          <div class="panel-head-title">全部知识页 <span class="badge" id="list-count">${visible}</span></div>
          <button class="icon-btn small" data-action="refresh-all" title="刷新列表" aria-label="刷新列表">
            <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 10-2.3 6.3M20 5v6h-6" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </div>
        <div class="list-filters">
          <div class="search-field">
            <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.7" fill="none"/><path d="M16 16l4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
            <input id="list-search" data-filter="q" type="search" placeholder="筛选标题、ID、描述…" value="${escAttr(state.filters.q)}" autocomplete="off" />
          </div>
          <div class="filter-row">
            <select data-filter="trust" aria-label="按信任档筛选">
              <option value="all" ${state.filters.trust === "all" ? "selected" : ""}>全部信任档</option>
              <option value="human-reviewed" ${state.filters.trust === "human-reviewed" ? "selected" : ""}>人审通过</option>
              <option value="machine-confirmed" ${state.filters.trust === "machine-confirmed" ? "selected" : ""}>机审确认</option>
              <option value="unverified" ${state.filters.trust === "unverified" ? "selected" : ""}>未审核</option>
            </select>
            <select data-filter="status" aria-label="按状态筛选">
              <option value="all" ${state.filters.status === "all" ? "selected" : ""}>全部状态</option>
              <option value="stable" ${state.filters.status === "stable" ? "selected" : ""}>稳定</option>
              <option value="draft" ${state.filters.status === "draft" ? "selected" : ""}>草稿</option>
              <option value="deprecated" ${state.filters.status === "deprecated" ? "selected" : ""}>弃用</option>
            </select>
          </div>
          <div class="filter-row">
            <select data-filter="type" aria-label="按类型筛选">
              <option value="all" ${state.filters.type === "all" ? "selected" : ""}>全部类型</option>
              ${typeOptions.map((t) => `<option value="${escAttr(t)}" ${state.filters.type === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
            </select>
            <label class="filter-check"><input type="checkbox" data-filter="staleOnly" ${state.filters.staleOnly ? "checked" : ""} /> 仅看已过期</label>
          </div>
        </div>
        <div class="bulk-bar hidden" id="bulk-bar"></div>
        <div class="page-list" id="page-list">${renderPageListInner()}</div>
      </section>
      <section class="page-editor" id="page-editor">${renderEditorHtml()}</section>
    </div>`;
  renderBulkBar();
  if (selectedPage) {
    const preview = $("#md-preview");
    if (preview) preview.innerHTML = renderMarkdown(state.draft?.body || "", { resolveLink });
  }
}

function normalizeArtifacts(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((a) => a && typeof a === "object" && a.sha256);
}

// 附件区的只读预览：视频可直接用原生播放器播放（支持拖动，依赖后端 206 Range），
// 图片（封面/海报）按网格展示原图。预览类型由 file-preview Ability 的 plan 决定，
// workbench 不再自己判断 MIME（能力可被知库/壹座/FACET/Packs 共用）。
function renderArtifactPreviewGallery(artifacts) {
  const byKind = { video: [], image: [] };
  for (const a of artifacts) {
    const plan = state.previewPlans?.[a.sha256];
    if (plan?.kind === "video") byKind.video.push({ artifact: a, plan });
    else if (plan?.kind === "image") byKind.image.push({ artifact: a, plan });
  }
  const videos = byKind.video;
  const images = byKind.image;
  if (!videos.length && !images.length) return "";
  const videoCards = videos
    .map(({ artifact: a, plan }) => {
      const sha = a.sha256;
      const name = a.name || sha.slice(0, 12);
      const mime = a.mime || "video/mp4";
      const rangeHint = plan.requiresRange ? "支持拖动进度" : "";
      return `<article class="artifact-preview-card video-preview-card">
        <video controls preload="metadata" playsinline src="${escAttr(artifactUrl(sha))}"></video>
        <div class="artifact-preview-meta">
          <div class="artifact-preview-name" title="${escAttr(name)}">${esc(name)}</div>
          <div class="artifact-sub">${esc(mime)} · ${fmtBytes(a.bytes)} · ${esc(sha.slice(0, 12))}…${rangeHint ? ` · ${esc(rangeHint)}` : ""}</div>
          <div class="artifact-preview-actions"><a class="btn tiny" href="${escAttr(artifactUrl(sha))}" target="_blank" rel="noopener" download="${escAttr(name)}">下载原文件</a></div>
        </div>
      </article>`;
    })
    .join("");
  const imageCards = images
    .map(({ artifact: a }) => {
      const sha = a.sha256;
      const name = a.name || sha.slice(0, 12);
      return `<a class="artifact-preview-card image-preview-card" href="${escAttr(artifactUrl(sha))}" target="_blank" rel="noopener" title="${escAttr(name)}">
        <img src="${escAttr(artifactUrl(sha))}" alt="${escAttr(name)}" loading="lazy" />
        <div class="artifact-preview-meta"><div class="artifact-preview-name">${esc(name)}</div><div class="artifact-sub">${fmtBytes(a.bytes)}</div></div>
      </a>`;
    })
    .join("");
  return `<section class="artifact-preview-section" data-preview-ability="file-preview">
    <div class="artifact-preview-head"><h4 class="section-title">成片与附件预览 <span class="badge">${videos.length + images.length}</span></h4><span class="field-hint">视频可直接播放；点击图片可查看原图 · 由 file-preview Ability 解析</span></div>
    ${videos.length ? `<div class="artifact-preview-group"><div class="artifact-preview-group-label">视频（${videos.length}）</div><div class="artifact-preview-grid video-grid">${videoCards}</div></div>` : ""}
    ${images.length ? `<div class="artifact-preview-group"><div class="artifact-preview-group-label">图片 / 封面（${images.length}）</div><div class="artifact-preview-grid image-grid">${imageCards}</div></div>` : ""}
  </section>`;
}

function renderEditorHtml() {
  if (state.pageLoading) {
    return `<div class="card editor-empty"><div class="empty-state"><div class="spinner"></div><p>正在加载知识页…</p></div></div>`;
  }
  if (state.pageError) {
    const notFound = state.pageError?.status === 404;
    return `<div class="card editor-empty"><div class="empty-state">
      <div class="empty-icon" style="background:var(--red-soft);border-color:var(--red-line);color:var(--red)">!</div>
      <h2>${notFound ? "页面不存在" : "加载失败"}</h2>
      <p>${esc(friendlyError(state.pageError))}</p>
      <div class="empty-actions">${notFound ? `<button class="btn primary" data-action="new-page-with-id" data-id="${escAttr(state.selectedId || "")}">用此 ID 新建</button><a class="btn ghost" href="#/pages">返回知识页列表</a>` : `<button class="btn primary" data-action="retry-page">重试</button>`}</div>
    </div></div>`;
  }
  const page = state.selectedPage;
  if (!page) {
    return `<div class="card editor-empty"><div class="empty-state">
      <div class="empty-icon"><svg viewBox="0 0 24 24"><path d="M6 3.5h9l4 4V20a.5.5 0 01-.5.5h-12A.5.5 0 016 20V3.5z" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linejoin="round"/><path d="M14.5 3.5V8H19M9 12h6M9 16h4" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round"/></svg></div>
      <h2>选择一张知识页开始编辑</h2>
      <p>左侧按 space 分组展示全部页面，支持筛选、多选批量操作。也可以直接新建一张页面。</p>
      <div class="empty-actions"><button class="btn primary" data-action="new-page">+ 新建知识页</button><a class="btn ghost" href="#/transfer">从 bundle 导入</a></div>
    </div></div>`;
  }
  const d = state.draft;
  const fm = page.frontmatter || {};
  const typeOptions = [...new Set([...(state.types || FALLBACK_TYPES), d.type].filter(Boolean))];
  const artifacts = normalizeArtifacts(fm.artifacts ?? page.artifacts);
  const bodyHtml = renderMarkdown(d.body || "", { resolveLink });
  const links = extractLinks(d.body || "").filter((l) => l.internal || /^https?:/i.test(l.rawTarget));
  const backlinks = Array.isArray(page.backlinks) ? page.backlinks : [];
  const hasComputation = Boolean(String(d.computation || "").trim());

  return `<article class="card editor-card mode-${state.editorMode}">
    <div class="editor-head">
      <div class="editor-title-wrap">
        <input class="editor-title-input" data-draft="title" value="${escAttr(d.title)}" placeholder="知识页标题" aria-label="标题" />
        <div class="editor-id-line">
          <code>${esc(page.id)}</code>
          ${page.scope === "team" ? `<span class="badge scope-team">共享</span>` : `<span class="badge">own</span>`}
          <span id="unsaved-indicator" class="unsaved-dot ${state.dirty ? "" : "hidden"}">未保存</span>
        </div>
      </div>
      <div class="editor-actions">
        <button class="btn primary small" data-action="save-page" ${state.dirty ? "" : "disabled"}>保存</button>
        <button class="btn small" data-action="verify-page">${page.trust === "human-reviewed" ? "再次审核" : "审核通过"}</button>
        <details class="menu">
          <summary class="btn small ghost">更多 ▾</summary>
          <div class="menu-pop">
            <div class="menu-label">发布</div>
            <button class="menu-item" data-action="publish-page">发布到共享团队</button>
            <button class="menu-item" data-action="publish-public-page">发布为公开只读页</button>
            <button class="menu-item" data-action="unpublish-public-page">撤回公开只读页</button>
            <div class="menu-divider"></div>
            <div class="menu-label">页面</div>
            <button class="menu-item" data-action="rename-page">重命名 / 移动 ID</button>
            <button class="menu-item danger" data-action="delete-page">删除知识页</button>
          </div>
        </details>
      </div>
    </div>
    <div class="editor-meta-bar">
      ${trustBadge(page.trust)}
      ${statusBadge(page.status)}
      ${page.stale ? `<span class="badge stale">已过期${page.stale_after ? ` · ${esc(page.stale_after)}` : ""}</span>` : ""}
      ${fm.stale_after ? `<span class="badge">复核期限 ${esc(fm.stale_after)}</span>` : ""}
      ${fm.superseded_by ? `<span class="badge amber">已被 ${esc(fm.superseded_by)} 取代</span>` : ""}
      ${hasComputation ? `<span class="badge violet">计算证明</span>` : ""}
      <span class="badge">${esc(d.type || "Concept")}</span>
    </div>

    ${renderArtifactPreviewGallery(artifacts)}

    <div class="editor-tabs-row">
      <div class="editor-tabs" role="tablist" aria-label="编辑模式">
        <button class="editor-tab ${state.editorMode === "edit" ? "active" : ""}" data-action="set-editor-mode" data-mode="edit">编辑</button>
        <button class="editor-tab ${state.editorMode === "split" ? "active" : ""}" data-action="set-editor-mode" data-mode="split">分栏</button>
        <button class="editor-tab ${state.editorMode === "preview" ? "active" : ""}" data-action="set-editor-mode" data-mode="preview">预览</button>
      </div>
      <span class="muted small">Markdown 正文 · 实时预览 · 支持 .md 内链</span>
    </div>

    <div class="editor-body-grid">
      <div class="editor-textarea-wrap">
        <div class="md-toolbar" role="toolbar" aria-label="Markdown 快捷插入">
          <button class="md-btn" data-action="md-insert" data-kind="heading" title="标题">H2</button>
          <button class="md-btn" data-action="md-insert" data-kind="bold" title="粗体"><strong>B</strong></button>
          <button class="md-btn" data-action="md-insert" data-kind="italic" title="斜体"><em>I</em></button>
          <button class="md-btn" data-action="md-insert" data-kind="code" title="行内代码">&lt;/&gt;</button>
          <button class="md-btn" data-action="md-insert" data-kind="link" title="链接">链接</button>
          <button class="md-btn" data-action="md-insert" data-kind="quote" title="引用">引用</button>
          <button class="md-btn" data-action="md-insert" data-kind="list" title="列表">列表</button>
          <button class="md-btn" data-action="md-insert" data-kind="hr" title="分隔线">—</button>
        </div>
        <textarea id="page-body-input" class="editor-textarea" data-draft="body" spellcheck="false" placeholder="在这里编写 Markdown 正文…">${esc(d.body || "")}</textarea>
      </div>
      <div class="editor-preview markdown" id="md-preview">${bodyHtml}</div>
    </div>

    <div class="editor-meta-section">
      <h4 class="section-title">元数据</h4>
      <div class="meta-grid">
        <div class="field">
          <label for="meta-type">类型</label>
          <select id="meta-type" data-draft="type">
            ${typeOptions.map((t) => `<option value="${escAttr(t)}" ${t === d.type ? "selected" : ""}>${esc(t)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="meta-status">状态</label>
          <select id="meta-status" data-draft="status">
            <option value="draft" ${d.status === "draft" ? "selected" : ""}>草稿 draft</option>
            <option value="stable" ${d.status === "stable" ? "selected" : ""}>稳定 stable</option>
            <option value="deprecated" ${d.status === "deprecated" ? "selected" : ""}>弃用 deprecated</option>
          </select>
        </div>
        <div class="field">
          <label for="meta-audience">可见范围 audience</label>
          <input id="meta-audience" data-draft="audience" value="${escAttr(d.audience)}" placeholder="留空 = 默认 / 如 platform" />
        </div>
        <div class="field span-2">
          <label for="meta-description">描述</label>
          <textarea id="meta-description" data-draft="description" rows="2" placeholder="一句话说明这张知识页的用途与边界">${esc(d.description || "")}</textarea>
        </div>
        <div class="field">
          <label for="meta-tags">标签 <span class="muted small">逗号分隔</span></label>
          <input id="meta-tags" data-draft="tagsText" value="${escAttr(d.tagsText)}" placeholder="如 product, architecture" />
        </div>
        <div class="field">
          <label for="meta-stale">复核期限 stale_after</label>
          <input id="meta-stale" type="date" data-draft="stale_after" value="${escAttr(String(d.stale_after || "").slice(0, 10))}" />
        </div>
        <div class="field">
          <label for="meta-superseded">被取代 superseded_by</label>
          <input id="meta-superseded" data-draft="superseded_by" value="${escAttr(d.superseded_by)}" placeholder="新页面 ID" />
        </div>
        <div class="field">
          <label for="meta-computation">计算证明 computation</label>
          <input id="meta-computation" data-draft="computation" value="${escAttr(d.computation)}" placeholder="如 bundle.concept-count" />
          <span class="field-hint">类型为 Attested Computation 时可运行并记录回执</span>
        </div>
        <div class="field">
          <label for="meta-runtime">计算运行时 runtime</label>
          <input id="meta-runtime" data-draft="runtime" list="runtime-options" value="${escAttr(d.runtime)}" placeholder="bundle-stats 或 daas" />
          <datalist id="runtime-options"><option value="bundle-stats"></option><option value="daas"></option></datalist>
          <span class="field-hint">bundle.concept-count 等内置计算使用 bundle-stats</span>
        </div>
      </div>
    </div>

    <div class="editor-meta-section">
      <div class="editor-extra-grid">
        <div class="panel-card">
          <h4 class="section-title">链接关系</h4>
          <div class="relation-list">
            ${
              backlinks.length
                ? backlinks
                    .map((b) => {
                      const bid = typeof b === "string" ? b : b.id || b.from || "";
                      const btitle = typeof b === "string" ? b : b.title || bid;
                      return `<div class="relation-row">
                        <button class="relation-main" data-action="open-page" data-id="${escAttr(bid)}">
                          <div class="relation-title">${esc(btitle)}</div><div class="relation-sub">← 反向链接 · ${esc(bid)}</div>
                        </button>
                        <span class="badge">backlink</span>
                      </div>`;
                    })
                    .join("")
                : `<div class="field-hint">暂无反向链接（其他页面链接到本页时会出现在这里）。</div>`
            }
            ${
              links.length
                ? links
                    .map((l) => {
                      const isInternal = l.internal;
                      const pid = isInternal ? l.id : null;
                      const canRemove = isInternal && l.label === l.id && l.rawTarget === `/${l.id}.md`;
                      return `<div class="relation-row">
                        ${
                          isInternal
                            ? `<button class="relation-main" data-action="open-page" data-id="${escAttr(resolveLink(l.rawTarget).exists ? pid : pid)}">
                                <div class="relation-title">${esc(l.label)}</div><div class="relation-sub">→ ${esc(l.id)}${resolveLink(l.rawTarget).exists ? "" : " · 目标不存在"}</div>
                              </button>`
                            : `<a class="relation-main" href="${escAttr(l.rawTarget)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit">
                                <div class="relation-title">${esc(l.label)}</div><div class="relation-sub">↗ ${esc(l.rawTarget)}</div>
                              </a>`
                        }
                        ${
                          canRemove
                            ? `<button class="icon-btn small" data-action="remove-link" data-to="${escAttr(l.id)}" title="移除该链接" aria-label="移除链接">✕</button>`
                            : `<span class="badge">${isInternal ? "link" : "external"}</span>`
                        }
                      </div>`;
                    })
                    .join("")
                : `<div class="field-hint">正文里还没有链接。可在下方添加页面链接，或直接写 [标题](目标.md)。</div>`
            }
          </div>
          <div class="add-link-row">
            <input id="add-link-input" type="text" placeholder="目标页面 ID，如 product/overview" autocomplete="off" />
            <button class="btn small" data-action="add-link">插入链接</button>
          </div>
          <div class="field-hint" style="margin-top:6px">会往正文末尾追加 <code>[目标ID](/ID.md)</code> 形式的链接。</div>
        </div>

        <div class="stack">
          <div class="panel-card">
            <h4 class="section-title">附件 <span class="badge" style="margin-left:auto">${artifacts.length}</span></h4>
            <div class="artifact-list">
              ${
                artifacts.length
                  ? artifacts
                      .map((a) => {
                        const mime = a.mime || a.contentType || "application/octet-stream";
                        const sha = a.sha256;
                        const name = a.name || sha.slice(0, 12);
                        const isImg = state.previewPlans?.[sha]?.kind === "image";
                        return `<div class="artifact-item">
                          <div class="artifact-thumb">${isImg ? `<img src="${escAttr(artifactUrl(sha))}" alt="${escAttr(name)}" loading="lazy" />` : `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M7 3.5h7l4 4V20a.5.5 0 01-.5.5h-10A.5.5 0 017 20V3.5z" stroke="currentColor" stroke-width="1.7" fill="none"/></svg>`}</div>
                          <div class="artifact-meta"><div class="artifact-name">${esc(name)}</div><div class="artifact-sub">${esc(mime)} · ${fmtBytes(a.bytes)} · ${esc(sha.slice(0, 12))}…</div></div>
                          <a class="icon-btn small" href="${escAttr(artifactUrl(sha))}" target="_blank" rel="noopener" download="${escAttr(name)}" title="下载">↓</a>
                          <button class="icon-btn small" data-action="remove-artifact" data-sha="${escAttr(sha)}" title="移除该附件" aria-label="移除附件">✕</button>
                        </div>`;
                      })
                      .join("")
                  : `<div class="field-hint">暂无附件。可上传图片、PDF 或任意文件；附件以 sha256 内容寻址存储。</div>`
              }
            </div>
            <div class="dropzone" data-action="trigger-artifact-upload" id="artifact-dropzone">点击上传附件（可多选）</div>
            <input type="file" id="artifact-file" data-artifact-file multiple hidden />
          </div>

          ${renderComputePanel()}
        </div>
      </div>
    </div>
  </article>`;
}

function renderComputePanel() {
  const page = state.selectedPage;
  if (!page) return "";
  const fm = page.frontmatter || {};
  const computation = fm.computation || "";
  const latest = state.computeLatest;
  const verdict = latest?.verdict || latest?.result?.verdict;
  const verdictClass = verdict === "attested" || verdict === "pass" || verdict === "passed" || verdict === "ok" ? "green" : verdict === "failed" || verdict === "fail" ? "red" : verdict === "unavailable" || verdict === "invalid" ? "amber" : "";
  const runtime = fm.runtime || "";
  return `<div class="panel-card" id="compute-panel">
    <h4 class="section-title">计算证明</h4>
    ${
      computation
        ? `<div class="row-between"><span class="muted small">声明：</span><code class="tag">${esc(typeof computation === "string" ? computation : JSON.stringify(computation))}</code>${runtime ? `<code class="tag">${esc(runtime)}</code>` : `<span class="badge amber">缺少 runtime</span>`}<button class="btn tiny" data-action="run-compute">运行计算</button></div>`
        : `<div class="field-hint">该页未声明 computation 字段。可在元数据「计算证明」中填写 <code>bundle.concept-count</code> 与 runtime <code>bundle-stats</code>，并将类型设为 <code>Attested Computation</code> 后运行。</div>`
    }
    <div class="compute-result">
      ${
        latest
          ? `<div class="compute-verdict"><span class="badge ${verdictClass}">${esc(verdict || "已记录")}</span><span>${esc(latest.computation || computation || "")}</span></div>
             <div class="compute-meta">${esc(latest.computedAt || latest.computed_at || "")}${latest.reason ? ` · ${esc(latest.reason)}` : ""}</div>
             <details class="report-details" style="padding:8px 0 0"><summary>查看回执</summary><pre class="json-view">${esc(prettyJson(latest))}</pre></details>`
          : `<div class="field-hint">${computation ? "尚无计算记录，点击「运行计算」生成证明回执。" : ""}</div>`
      }
    </div>
  </div>`;
}

// ── Review view ─────────────────────────────────────────────────────────────
function renderReviewView() {
  const queue = state.queue || [];
  const stale = state.stale || [];
  const pending = state.pages.filter((p) => (p.trust || "unverified") !== "human-reviewed");
  const sectionEmpty = (text) => `<div class="empty-state" style="padding:26px 12px"><p>${esc(text)}</p></div>`;

  $("#view").innerHTML =
    pageHead({
      eyebrow: "REVIEW & MAINTENANCE",
      title: "审核与维护",
      sub: "处理自动提名的待审核知识页、未审核草稿，以及超过复核期限的过期页面。",
      actions: `<a class="btn ghost" href="#/health">健康诊断 →</a>`,
    }) +
    `<div class="review-grid">
      <div class="stack">
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">审核队列</h3><div class="card-sub">被检索命中但尚未人审的提名；接受后提升为 human-reviewed</div></div><span class="badge ${queue.length ? "amber" : ""}">${queue.length}</span></div>
          <div class="card-body" style="padding:12px 0 0">
            ${
              queue.length
                ? queue
                    .map(
                      (q) => `<div class="queue-item">
                        <div class="queue-main">
                          <button class="queue-title-btn" data-action="open-page" data-id="${escAttr(q.conceptId)}">${esc(q.title || q.conceptId)}</button>
                          <div class="queue-id">${esc(q.conceptId)}</div>
                          <div class="queue-meta">
                            ${trustBadge(q.trust)}
                            <span class="queue-stat">命中 ${q.hitCount ?? 0}</span>
                            <span class="queue-stat">引用 ${q.citeCount ?? 0}</span>
                            ${q.lastUsedAt ? `<span class="queue-stat">最近使用 ${timeAgo(q.lastUsedAt)}</span>` : ""}
                            ${q.supersededBy ? `<span class="badge red">已被 ${esc(q.supersededBy)} 取代</span>` : ""}
                          </div>
                          ${q.reason ? `<div class="queue-reason">${esc(q.reason)}</div>` : ""}
                        </div>
                        <div class="queue-actions">
                          <button class="btn tiny primary" data-action="review-accept" data-id="${escAttr(q.conceptId)}">接受</button>
                          <button class="btn tiny ghost" data-action="review-ignore" data-id="${escAttr(q.conceptId)}">忽略</button>
                        </div>
                      </div>`,
                    )
                    .join("")
                : sectionEmpty("审核队列为空，没有待确认的提名。")
            }
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3 class="card-title">未审核页面</h3><div class="card-sub">信任档不是 human-reviewed 的全部页面（草稿 / 机审 / 未审）</div></div><span class="badge ${pending.length ? "amber" : ""}">${pending.length}</span></div>
          <div class="card-body" style="padding:12px 0 0">
            ${
              pending.length
                ? pending
                    .map(
                      (p) => `<div class="queue-item">
                        <div class="queue-main">
                          <button class="queue-title-btn" data-action="open-page" data-id="${escAttr(p.id)}">${esc(p.title || p.id)}</button>
                          <div class="queue-id">${esc(p.id)}</div>
                          <div class="queue-meta">${pageBadges(p)}${p.description ? `<span class="queue-stat" style="font-family:var(--font-sans)">${esc(truncate(p.description, 42))}</span>` : ""}</div>
                        </div>
                        <div class="queue-actions">
                          <button class="btn tiny primary" data-action="verify-id" data-id="${escAttr(p.id)}">审核通过</button>
                          <button class="btn tiny ghost" data-action="open-page" data-id="${escAttr(p.id)}">打开</button>
                        </div>
                      </div>`,
                    )
                    .join("")
                : sectionEmpty("全部页面都已人审通过。")
            }
          </div>
        </div>
      </div>

      <div class="stack">
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">已过期页面</h3><div class="card-sub">超过 stale_after 或长期未复核；核验后可继续使用</div></div><span class="badge ${stale.length ? "amber" : ""}">${stale.length}</span></div>
          <div class="card-body" style="padding:12px 0 0">
            ${
              stale.length
                ? stale
                    .map(
                      (s) => `<div class="queue-item">
                        <div class="queue-main">
                          <button class="queue-title-btn" data-action="open-page" data-id="${escAttr(s.id)}">${esc(s.title || s.id)}</button>
                          <div class="queue-id">${esc(s.id)}</div>
                          <div class="queue-meta">
                            <span class="badge stale">过期 ${s.overdue_days ?? "?"} 天</span>
                            ${s.stale_after ? `<span class="queue-stat">期限 ${esc(s.stale_after)}</span>` : ""}
                            <span class="queue-stat">上次核验 ${fmtDate(s.verifiedAt)}</span>
                          </div>
                        </div>
                        <div class="queue-actions">
                          <button class="btn tiny" data-action="verify-id" data-id="${escAttr(s.id)}">核验仍有效</button>
                          <button class="btn tiny ghost" data-action="open-page" data-id="${escAttr(s.id)}">打开</button>
                        </div>
                      </div>`,
                    )
                    .join("")
                : sectionEmpty("没有过期页面。")
            }
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">审核小贴士</h3></div></div>
          <div class="card-body muted small" style="line-height:1.75">
            <p style="margin:0 0 8px">· <strong>审核通过</strong>会记录 <code>verified</code> 审计信息，并把信任档提升为 <code>human-reviewed</code>。</p>
            <p style="margin:0 0 8px">· <strong>忽略提名</strong>只抑制本轮审核队列提示，不会修改页面正文与信任档。</p>
            <p style="margin:0">· 页面在「知识页 → 元数据」可调整状态、复核期限、被取代页面与标签。</p>
          </div>
        </div>
      </div>
    </div>`;
}

// ── Graph view ──────────────────────────────────────────────────────────────
function graphColor(trust) {
  if (trust === "human-reviewed") return "var(--green)";
  if (trust === "machine-confirmed") return "var(--amber)";
  return "var(--cyan)";
}
function computeGraphLayout(nodes, edges) {
  const W = 1000;
  const H = 640;
  const n = nodes.length;
  const idx = new Map(nodes.map((nd, i) => [nd.id, i]));
  const adj = Array.from({ length: n }, () => new Set());
  const validEdges = [];
  for (const e of edges) {
    const a = idx.get(e.from);
    const b = idx.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    validEdges.push([a, b]);
    adj[a].add(b);
    adj[b].add(a);
  }
  const cx = W / 2;
  const cy = H / 2;
  const pts = nodes.map((_nd, i) => {
    if (n <= 1) return { x: cx, y: cy };
    const angle = (i / n) * Math.PI * 2;
    const radius = Math.min(W, H) * 0.28;
    return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
  });
  if (n > 1 && n <= 160) {
    // Fruchterman-Reingold with capped forces + center gravity so nodes stay
    // inside the stage instead of sticking to borders; normalize into the padded box afterwards.
    const k = Math.sqrt((W * H) / n) * 0.5;
    let temp = W / 10;
    for (let iter = 0; iter < 300; iter++) {
      const disp = pts.map(() => ({ x: 0, y: 0 }));
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          let dx = pts[i].x - pts[j].x;
          let dy = pts[i].y - pts[j].y;
          let dist = Math.hypot(dx, dy) || 0.01;
          dx /= dist;
          dy /= dist;
          const force = Math.min((k * k) / dist, k * 1.2);
          disp[i].x += dx * force;
          disp[i].y += dy * force;
          disp[j].x -= dx * force;
          disp[j].y -= dy * force;
        }
      }
      for (const [a, b] of validEdges) {
        let dx = pts[a].x - pts[b].x;
        let dy = pts[a].y - pts[b].y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const force = Math.min((dist * dist) / k * 0.45, k * 1.2);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[a].x -= fx;
        disp[a].y -= fy;
        disp[b].x += fx;
        disp[b].y += fy;
      }
      for (let i = 0; i < n; i++) {
        disp[i].x += (cx - pts[i].x) * 0.15;
        disp[i].y += (cy - pts[i].y) * 0.15;
        const len = Math.hypot(disp[i].x, disp[i].y) || 1;
        const step = Math.min(len, temp);
        pts[i].x += (disp[i].x / len) * step;
        pts[i].y += (disp[i].y / len) * step;
      }
      temp *= 0.985;
    }
    const padLeft = 250;
    const padRight = 180;
    const padY = 70;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const availW = W - padLeft - padRight;
    const availH = H - padY * 2;
    const scale = Math.min(availW / spanX, availH / spanY, 1.45);
    const offsetX = padLeft + (availW - spanX * scale) / 2 - minX * scale;
    const offsetY = padY + (availH - spanY * scale) / 2 - minY * scale;
    for (const p of pts) {
      p.x = p.x * scale + offsetX;
      p.y = p.y * scale + offsetY;
    }
  } else if (n > 160) {
    const cols = Math.ceil(Math.sqrt(n * 1.55));
    const rows = Math.ceil(n / cols);
    for (let i = 0; i < n; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      pts[i] = {
        x: 70 + (col / Math.max(1, cols - 1)) * (W - 140),
        y: 70 + (row / Math.max(1, rows - 1)) * (H - 140),
      };
    }
  }
  return { positions: pts, edges: validEdges, adj, W, H };
}
function renderGraphHtml() {
  const graph = state.graph || { nodes: [], edges: [] };
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  if (!nodes.length) {
    $("#view").innerHTML =
      pageHead({ eyebrow: "GRAPH", title: "知识图谱", sub: "用节点与边展示知识页之间的链接关系。" }) +
      `<div class="card"><div class="empty-state">
        <div class="empty-icon"><svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5" stroke="currentColor" stroke-width="1.7" fill="none"/><circle cx="18" cy="8" r="2.5" stroke="currentColor" stroke-width="1.7" fill="none"/><circle cx="12" cy="18" r="2.5" stroke="currentColor" stroke-width="1.7" fill="none"/></svg></div>
        <h2>还没有可展示的图谱</h2><p>创建知识页并在正文中用 <code>[标题](目标.md)</code> 互相链接，图谱会自动建立。</p>
        <div class="empty-actions"><button class="btn primary" data-action="new-page">+ 新建知识页</button></div>
      </div></div>`;
    return;
  }
  const layout = computeGraphLayout(nodes, edges);
  state.graphLayout = layout;
  const { positions, edges: validEdges, adj, W, H } = layout;
  const degrees = adj.map((s) => s.size);
  const orphans = nodes.filter((_n, i) => degrees[i] === 0);
  const top = nodes
    .map((n, i) => ({ node: n, deg: degrees[i] }))
    .filter((x) => x.deg > 0)
    .sort((a, b) => b.deg - a.deg)
    .slice(0, 7);
  const v = state.graphVb;
  const radii = nodes.map((_nd, i) => 7 + Math.min(8, Math.sqrt(degrees[i]) * 3));
  const pairCounts = new Map();
  for (const [a, b] of validEdges) {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
  }
  const pairSeen = new Map();
  const edgeHtml = validEdges
    .map(([a, b]) => {
      const A = positions[a];
      const B = positions[b];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const total = pairCounts.get(key) || 1;
      const seen = pairSeen.get(key) || 0;
      pairSeen.set(key, seen + 1);
      const dx = B.x - A.x;
      const dy = B.y - A.y;
      const len = Math.hypot(dx, dy) || 1;
      let curv = 0;
      if (total > 1) {
        const dir = seen % 2 === 0 ? -1 : 1;
        curv = dir * Math.min(30, len * 0.16) * Math.ceil((seen + 1) / 2);
      }
      const mx = (A.x + B.x) / 2;
      const my = (A.y + B.y) / 2;
      const cx = mx + (-dy / len) * curv;
      const cy = my + (dx / len) * curv;
      const startVecX = cx - A.x;
      const startVecY = cy - A.y;
      const startLen = Math.hypot(startVecX, startVecY) || 1;
      const sx = A.x + (startVecX / startLen) * (radii[a] + 2);
      const sy = A.y + (startVecY / startLen) * (radii[a] + 2);
      const endVecX = B.x - cx;
      const endVecY = B.y - cy;
      const endLen = Math.hypot(endVecX, endVecY) || 1;
      const trim = radii[b] + 5;
      const ex = B.x - (endVecX / endLen) * trim;
      const ey = B.y - (endVecY / endLen) * trim;
      return `<path class="graph-edge" d="M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}" marker-end="url(#graph-arrow)" />`;
    })
    .join("");
  const nodeHtml = nodes
    .map((nd, i) => {
      const pos = positions[i];
      const r = radii[i];
      const label = truncate(nd.title || nd.id, 16);
      const search = `${nd.title || ""} ${nd.id || ""}`.toLowerCase();
      return `<g class="graph-node" data-action="open-page" data-id="${escAttr(nd.id)}" data-search="${escAttr(search)}" transform="translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})">
        <title>${esc(nd.title || nd.id)} · ${esc(nd.id)} · ${trustLabel(nd.trust)}</title>
        <circle r="${r.toFixed(1)}" fill="${graphColor(nd.trust)}"></circle>
        <text x="${(r + 5).toFixed(1)}" y="4">${esc(label)}</text>
      </g>`;
    })
    .join("");

  $("#view").innerHTML =
    pageHead({
      eyebrow: "GRAPH",
      title: "知识图谱",
      sub: `共 ${nodes.length} 个节点、${validEdges.length} 条有向链接。点击节点打开知识页，拖拽平移、滚轮缩放。`,
      actions: `<button class="btn ghost" data-action="reload-graph">重新计算布局</button><button class="btn primary" data-action="new-page">+ 新建知识页</button>`,
    }) +
    `<div class="graph-layout">
      <div class="card graph-stage">
        <div class="graph-toolbar">
          <div class="graph-legend">
            <span><span class="legend-dot green"></span>人审</span>
            <span><span class="legend-dot amber"></span>机审</span>
            <span><span class="legend-dot cyan"></span>未审</span>
            <span class="muted">· 节点越大连接越多</span>
          </div>
          <div class="graph-controls">
            <input class="search-field" id="graph-search-input" data-graph-query placeholder="高亮节点…" aria-label="高亮图谱节点" style="border:0;background:transparent;height:28px;padding:0 7px;font-size:12px;outline:none;width:118px" />
            <button class="icon-btn small" data-action="graph-zoom-out" title="缩小" aria-label="缩小">－</button>
            <button class="icon-btn small" data-action="graph-reset" title="复位视图" aria-label="复位视图">⟲</button>
            <button class="icon-btn small" data-action="graph-zoom-in" title="放大" aria-label="放大">＋</button>
          </div>
        </div>
        <svg id="graph-svg" class="graph-svg" viewBox="${v.x} ${v.y} ${v.w} ${v.h}" aria-label="知识图谱">
          <defs>
            <marker id="graph-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse" markerUnits="strokeWidth">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--line-strong)"></path>
            </marker>
          </defs>
          <g class="graph-edges">${edgeHtml}</g>
          <g class="graph-nodes">${nodeHtml}</g>
        </svg>
      </div>
      <aside class="graph-aside">
        <div class="card" style="padding:15px 16px">
          <div class="graph-stat-row">
            <div class="graph-stat"><strong>${nodes.length}</strong><span>节点</span></div>
            <div class="graph-stat"><strong>${validEdges.length}</strong><span>链接</span></div>
            <div class="graph-stat"><strong>${orphans.length}</strong><span>孤岛</span></div>
          </div>
          <p class="graph-note" style="margin:11px 0 0">颜色代表信任档：人审通过（绿）、机审确认（琥珀）、未审核（青）。</p>
        </div>
        <div class="panel-card">
          <h4 class="section-title">连接最多</h4>
          <div class="relation-list">
            ${
              top.length
                ? top
                    .map(
                      ({ node, deg }) => `<div class="relation-row">
                        <button class="relation-main" data-action="open-page" data-id="${escAttr(node.id)}">
                          <div class="relation-title">${esc(node.title || node.id)}</div><div class="relation-sub">${esc(node.id)}</div>
                        </button>
                        <span class="badge">${deg} 链接</span>
                      </div>`,
                    )
                    .join("")
                : `<div class="field-hint">暂无带链接的页面。</div>`
            }
          </div>
        </div>
        <div class="panel-card">
          <h4 class="section-title">孤岛页面 <span class="badge" style="margin-left:auto">${orphans.length}</span></h4>
          <div class="relation-list" style="max-height:220px;overflow:auto">
            ${
              orphans.length
                ? orphans
                    .slice(0, 20)
                    .map(
                      (o) => `<div class="relation-row">
                        <button class="relation-main" data-action="open-page" data-id="${escAttr(o.id)}">
                          <div class="relation-title">${esc(o.title || o.id)}</div><div class="relation-sub">${esc(o.id)}</div>
                        </button>
                      </div>`,
                    )
                    .join("") + (orphans.length > 20 ? `<div class="field-hint">还有 ${orphans.length - 20} 个孤岛页面…</div>` : "")
                : `<div class="field-hint">所有页面都至少有一条链接。</div>`
            }
          </div>
        </div>
      </aside>
    </div>`;
  bindGraphInteractions();
}
function applyGraphViewBox() {
  const svg = $("#graph-svg");
  if (!svg || !state.graphVb) return;
  const v = state.graphVb;
  svg.setAttribute("viewBox", `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`);
}
function zoomGraph(factor, cx = 0.5, cy = 0.5) {
  const v = state.graphVb;
  if (!v) return;
  const nextW = Math.max(280, Math.min(2200, v.w * factor));
  const nextH = nextW * (640 / 1000);
  const px = v.x + v.w * cx;
  const py = v.y + v.h * cy;
  const nx = px - nextW * cx;
  const ny = py - nextH * cy;
  state.graphVb = {
    x: Math.max(-800, Math.min(1400, nx)),
    y: Math.max(-600, Math.min(1000, ny)),
    w: nextW,
    h: nextH,
  };
  applyGraphViewBox();
}
function bindGraphInteractions() {
  const svg = $("#graph-svg");
  if (!svg) return;
  let drag = null;
  svg.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".graph-node")) return;
    drag = { px: e.clientX, py: e.clientY, vb: { ...state.graphVb } };
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const rect = svg.getBoundingClientRect();
    const dx = ((e.clientX - drag.px) * drag.vb.w) / Math.max(1, rect.width);
    const dy = ((e.clientY - drag.py) * drag.vb.h) / Math.max(1, rect.height);
    state.graphVb = { ...drag.vb, x: drag.vb.x - dx, y: drag.vb.y - dy };
    applyGraphViewBox();
  });
  const endDrag = (e) => {
    if (!drag) return;
    drag = null;
    try {
      svg.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);
  svg.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const cx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const cy = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      zoomGraph(e.deltaY > 0 ? 1.1 : 0.9, cx, cy);
    },
    { passive: false },
  );
}
function filterGraphNodes(query) {
  const q = String(query || "").trim().toLowerCase();
  $$(".graph-node").forEach((el) => {
    const match = !q || (el.dataset.search || "").includes(q);
    el.classList.toggle("dim", Boolean(q) && !match);
    el.classList.toggle("match", Boolean(q) && match);
  });
}
async function showGraphView() {
  $("#view").innerHTML = `<div class="card"><div class="boot-splash"><div class="boot-spinner"></div><p>正在加载知识图谱…</p></div></div>`;
  try {
    const graph = await knowledge.graph();
    if (state.route !== "graph") return;
    state.graph = { nodes: graph.nodes || [], edges: graph.edges || [] };
    state.graphError = null;
    state.graphVb = { x: 0, y: 0, w: 1000, h: 640 };
    renderGraphHtml();
  } catch (err) {
    if (state.route !== "graph") return;
    state.graphError = err;
    $("#view").innerHTML =
      pageHead({ eyebrow: "GRAPH", title: "知识图谱", sub: "用节点与边展示知识页之间的链接关系。" }) +
      `<div class="card"><div class="empty-state"><div class="empty-icon" style="background:var(--red-soft);border-color:var(--red-line);color:var(--red)">!</div>
        <h2>加载图谱失败</h2><p>${esc(friendlyError(err))}</p><div class="empty-actions"><button class="btn primary" data-action="reload-graph">重试</button></div>
      </div></div>`;
  }
}

// ── Health view ─────────────────────────────────────────────────────────────
async function showHealthView() {
  $("#view").innerHTML = `<div class="card"><div class="boot-splash"><div class="boot-spinner"></div><p>正在读取健康诊断与维护数据…</p></div></div>`;
  try {
    const declaredPages = (state.pages || []).filter((p) => String(p.frontmatter?.computation || "").trim());
    const [digest, computations] = await Promise.all([knowledge.digest(), knowledge.computations()]);
    const latestPairs = await Promise.all(
      declaredPages.map(async (p) => {
        try {
          const res = await knowledge.computeLatest(p.id);
          return [p.id, res?.latest || null];
        } catch {
          return [p.id, null];
        }
      }),
    );
    if (state.route !== "health") return;
    state.digest = digest;
    state.computations = Array.isArray(computations?.computations) ? computations.computations : [];
    state.computationLatest = Object.fromEntries(latestPairs);
    state.healthExtrasError = null;
  } catch (err) {
    if (state.route !== "health") return;
    state.healthExtrasError = err;
  }
  if (state.route === "health") renderHealthHtml();
}
function renderHealthHtml() {
  const h = state.health || {};
  const diagnostics = Array.isArray(h.diagnostics) ? h.diagnostics : [];
  const filtered = diagnostics.filter((d) => state.healthFilter === "all" || d.severity === state.healthFilter);
  const reviewDebt = Array.isArray(h.reviewDebt) ? h.reviewDebt : [];
  const metrics = state.metrics || {};
  const digest = state.digest;
  const computations = state.computations;
  const errorCount = h.errorCount ?? diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = h.warningCount ?? diagnostics.filter((d) => d.severity === "warning").length;

  const diagHtml = filtered.length
    ? filtered
        .map((d) => {
          const pid = safeIdFromRel(d.rel);
          return `<div class="diag-item ${escAttr(d.severity)}">
            <span class="diag-sev"></span>
            <div class="diag-main">
              <div class="diag-msg">${esc(d.message)}</div>
              <div class="diag-ref"><span class="badge ${d.severity === "error" ? "red" : d.severity === "warning" ? "amber" : ""}">${esc(d.severity || "info")}</span><code>${esc(d.ruleId)}</code>${pid ? `<button data-action="open-page" data-id="${escAttr(pid)}">${esc(d.rel)} →</button>` : `<span class="mono">${esc(d.rel)}</span>`}</div>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="empty-state" style="padding:28px 12px"><h3>没有诊断项</h3><p>${diagnostics.length ? "当前筛选下没有结果。" : "知识库 lint 检查通过，没有发现诊断问题。"}</p></div>`;

  const mapHtml = state.mapResult
    ? `<div class="card"><div class="card-head"><div><h3 class="card-title">索引地图结果</h3><div class="card-sub">最近一次生成</div></div></div><div class="card-body"><pre class="pre-block">${esc(prettyJson(state.mapResult))}</pre></div></div>`
    : "";

  const digestHtml = digest
    ? `<div class="card">
        <div class="card-head"><div><h3 class="card-title">维护摘要 Digest</h3><div class="card-sub">定期汇总新变更、孤岛、未解析链接与过期内容</div></div></div>
        <div class="card-body" style="padding-bottom:8px">
          <div class="row" style="gap:6px;margin-bottom:8px">
            <span class="badge ${digest.status?.running ? "amber" : "green"}">${digest.status?.running ? "运行中" : "空闲"}</span>
            <span class="badge">复核期限 ${digest.status?.reviewAgeDays ?? "—"} 天</span>
            <span class="badge ${digest.status?.webhookConfigured ? "cyan" : ""}">Webhook ${digest.status?.webhookConfigured ? "已配置" : "未配置"}</span>
            <button class="btn tiny primary" data-action="run-digest" style="margin-left:auto">运行摘要</button>
          </div>
        </div>
        ${
          Array.isArray(digest.recent) && digest.recent.length
            ? digest.recent
                .map((d) => {
                  const when = d.ranAt || d.createdAt || d.at || "";
                  return `<div class="digest-item">
                    <div class="digest-head">
                      <strong>${esc(fmtDateTime(when))}</strong>
                      <span class="row" style="gap:5px">
                        ${d.ok === false ? `<span class="badge red">失败</span>` : `<span class="badge green">成功</span>`}
                        ${d.skipped ? `<span class="badge">跳过</span>` : d.delivered ? `<span class="badge cyan">已投递</span>` : `<span class="badge">未投递</span>`}
                      </span>
                    </div>
                    <div class="digest-meta">${d.error ? `错误：${esc(d.error)}` : d.summary ? esc(typeof d.summary === "string" ? d.summary : JSON.stringify(d.summary)) : "—"}</div>
                    <details class="report-details" style="padding:5px 0 0"><summary>查看原始记录</summary><pre class="json-view">${esc(prettyJson(d))}</pre></details>
                  </div>`;
                })
                .join("")
            : `<div class="empty-state" style="padding:20px 12px"><p>尚未运行过维护摘要。</p></div>`
        }
      </div>`
    : `<div class="card"><div class="empty-state" style="padding:26px 12px"><p>${state.healthExtrasError ? `摘要读取失败：${esc(friendlyError(state.healthExtrasError))}` : "正在读取摘要状态…"}</p></div></div>`;

  const declaredComputations = (state.pages || []).filter((p) => String(p.frontmatter?.computation || "").trim());
  const specs = Array.isArray(computations) ? computations : [];
  const latestMap = state.computationLatest || {};
  const declaredHtml = declaredComputations.length
    ? declaredComputations
        .map((p) => {
          const fm = p.frontmatter || {};
          const latest = latestMap[p.id];
          const verdict = latest?.verdict || "";
          const verdictClass =
            verdict === "attested" || verdict === "pass" || verdict === "passed" || verdict === "ok"
              ? "green"
              : verdict === "failed" || verdict === "fail"
                ? "red"
                : verdict === "unavailable" || verdict === "invalid"
                  ? "amber"
                  : "";
          const meta = [
            p.id,
            fm.computation,
            fm.runtime ? `runtime: ${fm.runtime}` : "",
            latest?.computedAt ? fmtDateTime(latest.computedAt) : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return `<div class="compute-item">
            <div class="ci-main">
              <button class="ci-title ci-link" data-action="open-page" data-id="${escAttr(p.id)}">${esc(p.title || p.id)}</button>
              <div class="ci-sub">${esc(meta)}</div>
            </div>
            <span class="badge ${verdictClass}">${esc(verdict || "未运行")}</span>
            <button class="icon-btn small" data-action="open-page" data-id="${escAttr(p.id)}" title="打开页面">→</button>
          </div>`;
        })
        .join("")
    : `<div class="empty-state" style="padding:20px 12px"><p>还没有页面声明 computation。可在知识页的元数据中填写 computation 与 runtime。</p></div>`;
  const specsHtml = specs.length
    ? `<div class="compute-specs">
        <div class="compute-subhead">可用计算（runtime 提供）</div>
        ${specs
          .map((spec) => {
            const params = spec.params && typeof spec.params === "object" ? Object.keys(spec.params) : [];
            return `<div class="compute-item">
              <div class="ci-main">
                <div class="ci-title">${esc(spec.id || spec.computation || "—")}</div>
                <div class="ci-sub">runtime: ${esc(spec.runtime || "—")}${params.length ? ` · 参数: ${esc(params.join(", "))}` : " · 无参数"}</div>
              </div>
              <span class="badge cyan">可用</span>
            </div>`;
          })
          .join("")}
      </div>`
    : "";
  const computationsHtml = computations
    ? `<div class="card">
        <div class="card-head"><div><h3 class="card-title">计算证明</h3><div class="card-sub">页面声明、最近回执与可用 runtime 计算</div></div><span class="badge">${declaredComputations.length} 页声明</span></div>
        <div class="card-body" style="padding:10px 0 0">
          ${declaredHtml}
          ${specsHtml}
        </div>
      </div>`
    : "";

  $("#view").innerHTML =
    pageHead({
      eyebrow: "HEALTH & INDEX",
      title: "健康与索引",
      sub: "索引状态、lint 诊断、审核欠债、维护摘要与计算证明统一在这里查看和触发。",
      actions: `<button class="btn" data-action="reindex">重新索引</button><button class="btn" data-action="generate-map">生成索引地图</button><button class="btn primary" data-action="run-digest">运行维护摘要</button>`,
    }) +
    (!h.indexReady || h.indexStale
      ? `<div class="banner warn"><span>⚠</span><div><strong>索引状态需要注意：</strong>${!h.indexReady ? "索引尚未就绪，搜索可能返回 503。" : "索引已落后于 bundle 内容，建议执行重新索引。"}</div></div>`
      : "") +
    (state.healthExtrasError
      ? `<div class="banner warn"><span>⚠</span><div>部分维护数据读取失败：${esc(friendlyError(state.healthExtrasError))}</div></div>`
      : "") +
    `<div class="health-top">
      <div class="card stat-card ${h.indexReady && !h.indexStale ? "green" : "amber"}">
        <div class="stat-label">索引状态</div>
        <div class="stat-value" style="font-size:24px">${h.indexReady ? (h.indexStale ? "需更新" : "就绪") : "未就绪"}</div>
        <div class="stat-meta">已索引 ${h.indexedConcepts ?? "—"} / ${h.conceptCount ?? state.pages.length} 页${h.bundledConcepts != null ? ` · 随包 ${h.bundledConcepts}` : ""}</div>
      </div>
      <div class="card stat-card">
        <div class="stat-label">错误</div>
        <div class="stat-value" style="color:${errorCount ? "var(--red)" : "var(--ink)"}">${errorCount}</div>
        <div class="stat-meta">${errorCount ? "需要修复后重新索引" : "无 error 级诊断"}</div>
      </div>
      <div class="card stat-card amber">
        <div class="stat-label">警告</div>
        <div class="stat-value" style="color:${warningCount ? "var(--amber)" : "var(--ink)"}">${warningCount}</div>
        <div class="stat-meta">${warningCount ? "建议人工复核" : "无 warning 级诊断"}</div>
      </div>
      <div class="card stat-card violet">
        <div class="stat-label">审核欠债</div>
        <div class="stat-value">${reviewDebt.length}</div>
        <div class="stat-meta">${reviewDebt.length ? "长期未复核页面" : "没有长期未复核页面"}</div>
      </div>
    </div>
    <div class="health-grid">
      <div class="stack">
        <div class="card">
          <div class="card-head">
            <div><h3 class="card-title">Lint 诊断</h3><div class="card-sub">${h.conceptCount ?? state.pages.length} 个概念页 · ${diagnostics.length} 条诊断</div></div>
            <div class="diag-filters">
              <button class="chip-filter ${state.healthFilter === "all" ? "active" : ""}" data-action="health-filter" data-filter="all">全部</button>
              <button class="chip-filter ${state.healthFilter === "error" ? "active" : ""}" data-action="health-filter" data-filter="error">错误 ${errorCount}</button>
              <button class="chip-filter ${state.healthFilter === "warning" ? "active" : ""}" data-action="health-filter" data-filter="warning">警告 ${warningCount}</button>
            </div>
          </div>
          <div class="card-body" style="padding:10px 0 0">
            <div class="diag-list">${diagHtml}</div>
            <details class="report-details"><summary>查看全文 lint 报告</summary><pre class="pre-block">${esc(h.report || "（无报告）")}</pre></details>
          </div>
        </div>
        ${mapHtml}
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">审核欠债明细</h3><div class="card-sub">超过复核期限未再审核的页面</div></div></div>
          <div class="card-body" style="padding:10px 0 0">
            ${
              reviewDebt.length
                ? reviewDebt
                    .map((b) => {
                      const pid = safeIdFromRel(b.rel || b.id);
                      return `<div class="queue-item" style="padding:10px 16px">
                        <div class="queue-main">
                          <div class="queue-title-btn" style="cursor:default">${esc(b.rel || b.conceptId || "")}</div>
                          <div class="queue-reason">${esc(b.message || "")}</div>
                        </div>
                        ${pid ? `<button class="btn tiny" data-action="open-page" data-id="${escAttr(pid)}">打开</button>` : ""}
                      </div>`;
                    })
                    .join("")
                : `<div class="empty-state" style="padding:20px 12px"><p>没有审核欠债。</p></div>`
            }
          </div>
        </div>
      </div>
      <div class="stack">
        ${digestHtml}
        ${computationsHtml}
        <div class="card">
          <div class="card-head"><div><h3 class="card-title">原始读数</h3><div class="card-sub">/api/knowledge/metrics</div></div></div>
          <div class="card-body" style="padding-top:10px">
            <pre class="pre-block">${esc(prettyJson(metrics))}</pre>
          </div>
        </div>
      </div>
    </div>`;
}

// ── Feeds view ──────────────────────────────────────────────────────────────
function feedSliceChips(slice) {
  const s = slice || {};
  const chips = [];
  if (s.min_trust) chips.push(`<span class="badge cyan">min_trust: ${esc(s.min_trust)}</span>`);
  if (Array.isArray(s.status) && s.status.length) s.status.forEach((v) => chips.push(`<span class="badge">status: ${esc(v)}</span>`));
  if (Array.isArray(s.types) && s.types.length) s.types.forEach((v) => chips.push(`<span class="badge violet">type: ${esc(v)}</span>`));
  if (Array.isArray(s.spaces) && s.spaces.length) s.spaces.forEach((v) => chips.push(`<span class="badge">space: ${esc(v)}</span>`));
  if (Array.isArray(s.tags) && s.tags.length) s.tags.forEach((v) => chips.push(`<span class="badge">tag: ${esc(v)}</span>`));
  if (s.map) chips.push(`<span class="badge amber">map: ${esc(s.map)}</span>`);
  if (s.include_deprecated) chips.push(`<span class="badge amber">含弃用</span>`);
  return chips.length ? chips.join("") : `<span class="badge">无额外切片限制</span>`;
}
function renderFeedsHtml() {
  const feeds = state.feeds || [];
  const cards = feeds.length
    ? feeds
        .map((f) => {
          const disabled = Boolean(f.disabledAt);
          const expired = f.expiresAt && Date.parse(f.expiresAt) < Date.now();
          return `<div class="card feed-card">
            <div class="feed-head">
              <div style="min-width:0">
                <div class="feed-name">${esc(f.label || f.id)}</div>
                <div class="feed-id">feedId: ${esc(f.id)}</div>
              </div>
              <div class="row" style="gap:5px">
                ${disabled ? `<span class="badge red">已停用</span>` : expired ? `<span class="badge amber">已过期</span>` : `<span class="badge green">启用中</span>`}
              </div>
            </div>
            <div class="feed-slice">${feedSliceChips(f.slice)}</div>
            <div class="feed-meta">
              <span>所有者：<strong>${esc(f.ownerScope || "—")}</strong></span>
              <span>创建：<strong>${esc(fmtDate(f.createdAt))}</strong></span>
              <span>最近使用：<strong>${esc(timeAgo(f.lastUsedAt))}</strong></span>
              <span>读取次数：<strong>${f.readCount ?? 0}</strong></span>
              <span>到期：<strong>${f.expiresAt ? esc(fmtDateTime(f.expiresAt)) : "永不过期"}</strong></span>
              <span>停用：<strong>${f.disabledAt ? esc(fmtDateTime(f.disabledAt)) : "—"}</strong></span>
            </div>
            <div class="feed-endpoint">GET /api/knowledge/feed/search?q=关键词&amp;feedId=${esc(f.id)}</div>
            <div class="feed-actions">
              <button class="btn tiny" data-action="copy-text" data-text="${escAttr(f.id)}">复制 ID</button>
              <button class="btn tiny" data-action="feed-edit" data-id="${escAttr(f.id)}">编辑</button>
              ${
                disabled
                  ? `<button class="btn tiny" data-action="feed-enable" data-id="${escAttr(f.id)}">启用</button>`
                  : `<button class="btn tiny" data-action="feed-disable" data-id="${escAttr(f.id)}">停用</button>`
              }
              <button class="btn tiny amber" data-action="feed-rotate" data-id="${escAttr(f.id)}">轮换</button>
              <button class="btn tiny danger" data-action="feed-delete" data-id="${escAttr(f.id)}">删除</button>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="card" style="grid-column:1/-1"><div class="empty-state">
        <div class="empty-icon"><svg viewBox="0 0 24 24"><path d="M5 11.5a8 8 0 0114 0M7.8 15a4.5 4.5 0 018.4 0" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round"/><circle cx="12" cy="19" r="1.5" fill="currentColor"/></svg></div>
        <h2>还没有访问 Feed</h2>
        <p>Feed 是带范围切片的只读检索入口：限定最低信任档、类型、状态、space、标签或 MOC 地图，只暴露允许范围内的已审核知识。</p>
        <div class="empty-actions"><button class="btn primary" data-action="feed-new">+ 新建第一个 Feed</button></div>
      </div></div>`;

  $("#view").innerHTML =
    pageHead({
      eyebrow: "ACCESS FEEDS",
      title: "访问 Feed",
      sub: "为外部调用方创建受限只读入口。默认最低信任档为 human-reviewed；轮换会生成新 feedId 并立即停用旧 ID。",
      actions: `<button class="btn primary" data-action="feed-new">+ 新建 Feed</button>`,
    }) +
    (state.feedsError
      ? `<div class="banner error"><span>!</span><div><strong>读取 Feed 失败：</strong>${esc(friendlyError(state.feedsError))} <button class="btn tiny" data-action="reload-feeds" style="margin-left:8px">重试</button></div></div>`
      : `<div class="banner"><span>ⓘ</span><div>调用方使用 <code>/api/knowledge/feed/search?q=…&amp;feedId=…</code> 或 <code>/api/knowledge/feed/pages/:id?feedId=…</code> 按切片检索与读取；被切片排除或未达信任档的页面不可见。</div></div>`) +
    `<div class="feed-grid">${cards}</div>`;
}
async function showFeedsView() {
  if (!state.feedsLoaded) {
    $("#view").innerHTML = `<div class="card"><div class="boot-splash"><div class="boot-spinner"></div><p>正在读取 Feed…</p></div></div>`;
  }
  try {
    const res = await knowledge.feeds();
    if (state.route !== "feeds") return;
    state.feeds = Array.isArray(res?.feeds) ? res.feeds : [];
    state.feedsError = null;
    state.feedsLoaded = true;
  } catch (err) {
    if (state.route !== "feeds") return;
    state.feedsError = err;
    state.feedsLoaded = true;
  }
  if (state.route === "feeds") renderFeedsHtml();
}
function openFeedModal(feed = null) {
  const slice = feed?.slice || { min_trust: "human-reviewed" };
  const types = state.types && state.types.length ? state.types : FALLBACK_TYPES;
  const selectedTypes = new Set(slice.types || []);
  const selectedStatus = new Set(slice.status || []);
  const body = `<form id="feed-form" class="inline-form" autocomplete="off">
    <div class="meta-grid">
      <div class="field">
        <label for="feed-id">Feed ID</label>
        <input id="feed-id" name="id" value="${escAttr(feed?.id || "")}" placeholder="如 partner-readonly" ${feed ? "disabled" : ""} />
        <span class="field-hint">${feed ? "ID 不可修改；轮换会生成新 ID" : "仅限字母数字 . _ -，建议语义化"}</span>
      </div>
      <div class="field span-2">
        <label for="feed-label">名称 / 用途</label>
        <input id="feed-label" name="label" value="${escAttr(feed?.label || "")}" placeholder="如：合作方知识检索只读入口" />
      </div>
      <div class="field">
        <label for="feed-min-trust">最低信任档 min_trust</label>
        <select id="feed-min-trust" name="min_trust">
          <option value="human-reviewed" ${(slice.min_trust || "human-reviewed") === "human-reviewed" ? "selected" : ""}>human-reviewed（最严格，默认）</option>
          <option value="machine-confirmed" ${slice.min_trust === "machine-confirmed" ? "selected" : ""}>machine-confirmed</option>
          <option value="unverified" ${slice.min_trust === "unverified" ? "selected" : ""}>unverified（最宽松）</option>
        </select>
      </div>
      <div class="field span-2">
        <label for="feed-expires">到期时间（可选）</label>
        <input id="feed-expires" name="expiresAt" type="datetime-local" value="${escAttr(toLocalInput(feed?.expiresAt))}" />
        <span class="field-hint">留空 = 永不过期</span>
      </div>
      <div class="field span-3">
        <label>类型限制 types <span class="muted small">不勾选 = 全部类型</span></label>
        <div class="check-grid">${types.map((t) => `<label><input type="checkbox" name="types" value="${escAttr(t)}" ${selectedTypes.has(t) ? "checked" : ""} /> ${esc(t)}</label>`).join("")}</div>
      </div>
      <div class="field span-3">
        <label>状态限制 status <span class="muted small">不勾选 = 全部状态</span></label>
        <div class="check-grid">
          ${["stable", "draft", "deprecated"].map((s) => `<label><input type="checkbox" name="status" value="${s}" ${selectedStatus.has(s) ? "checked" : ""} /> ${statusLabel(s)} ${s}</label>`).join("")}
        </div>
      </div>
      <div class="field span-2">
        <label for="feed-spaces">space 限制 <span class="muted small">逗号分隔</span></label>
        <input id="feed-spaces" name="spaces" value="${escAttr((slice.spaces || []).join(", "))}" placeholder="如 product, engineering" />
      </div>
      <div class="field">
        <label for="feed-tags">标签限制 tags <span class="muted small">逗号分隔</span></label>
        <input id="feed-tags" name="tags" value="${escAttr((slice.tags || []).join(", "))}" placeholder="如 public, api" />
      </div>
      <div class="field span-2">
        <label for="feed-map">地图限制 map <span class="muted small">MOC 概念 ID，可选</span></label>
        <input id="feed-map" name="map" value="${escAttr(slice.map || "")}" placeholder="如 guides/moc" />
      </div>
      <div class="field">
        <label>&nbsp;</label>
        <label class="filter-check"><input type="checkbox" name="include_deprecated" ${slice.include_deprecated ? "checked" : ""} /> 包含已弃用页面</label>
      </div>
    </div>
    <div class="field">
      <label>切片预览</label>
      <pre class="json-view" id="feed-slice-preview"></pre>
    </div>
  </form>`;

  const modal = showModal({
    title: feed ? "编辑 Feed" : "新建访问 Feed",
    subtitle: "Feed 只能读取切片内且达到最低信任档的页面；不会暴露范围外知识。",
    body,
    footer: `<button class="btn ghost" data-modal-close>取消</button><button class="btn primary" id="feed-submit">${feed ? "保存修改" : "创建 Feed"}</button>`,
  });
  const form = modal.querySelector("#feed-form");
  const buildSlice = () => {
    const out = { min_trust: form.querySelector('[name="min_trust"]').value || "human-reviewed" };
    const typesChecked = $$('input[name="types"]:checked', form).map((el) => el.value);
    if (typesChecked.length) out.types = typesChecked;
    const statusChecked = $$('input[name="status"]:checked', form).map((el) => el.value);
    if (statusChecked.length) out.status = statusChecked;
    const spaces = splitCsv(form.querySelector('[name="spaces"]').value);
    if (spaces.length) out.spaces = spaces;
    const tags = splitCsv(form.querySelector('[name="tags"]').value);
    if (tags.length) out.tags = tags;
    const map = form.querySelector('[name="map"]').value.trim();
    if (map) out.map = map;
    if (form.querySelector('[name="include_deprecated"]').checked) out.include_deprecated = true;
    return out;
  };
  const updatePreview = () => {
    const pre = modal.querySelector("#feed-slice-preview");
    if (pre) pre.textContent = prettyJson(buildSlice());
  };
  form.addEventListener("change", updatePreview);
  form.addEventListener("input", updatePreview);
  updatePreview();
  modal.querySelector("#feed-submit").addEventListener("click", async () => {
    const id = form.querySelector('[name="id"]').value.trim();
    const label = form.querySelector('[name="label"]').value.trim();
    if (!feed && !id) {
      toast("请填写 Feed ID", "error");
      return;
    }
    if (!label) {
      toast("请填写 Feed 名称", "error");
      return;
    }
    const expiresRaw = form.querySelector('[name="expiresAt"]').value;
    const expiresAt = expiresRaw ? new Date(expiresRaw).toISOString() : null;
    const slice = buildSlice();
    const btn = modal.querySelector("#feed-submit");
    btn.disabled = true;
    try {
      if (feed) {
        await knowledge.feedUpdate(feed.id, { label, slice, expiresAt });
        toast("Feed 已更新", "success");
      } else {
        await knowledge.feedCreate({ id, label, slice, ...(expiresAt ? { expiresAt } : {}) });
        toast(`Feed「${id}」已创建`, "success");
      }
      closeModal();
      state.feedsLoaded = false;
      await showFeedsView();
    } catch (err) {
      toastError(err);
      btn.disabled = false;
    }
  });
}

// ── Public view ─────────────────────────────────────────────────────────────
function renderPublicHtml() {
  const health = state.publicHealth || {};
  const pages = state.publicPages || [];
  const cards = pages.length
    ? pages
        .map((p) => {
          const artifacts = Array.isArray(p.artifacts) ? p.artifacts : [];
          return `<div class="card public-card">
            <div class="row-between">
              <div style="min-width:0"><div class="public-card-title">${esc(p.title || p.id)}</div><div class="feed-id">${esc(p.id)}</div></div>
              <div class="row" style="gap:5px"><span class="badge cyan">${esc(p.type || "page")}</span>${statusBadge(p.status)}</div>
            </div>
            ${p.description ? `<div class="public-card-desc">${esc(p.description)}</div>` : ""}
            <div class="public-body-preview">${esc(plainExcerpt(p.body || "", 260))}</div>
            <div class="feed-meta">
              <span>附件：<strong>${artifacts.length}</strong></span>
              <span>状态：<strong>${esc(statusLabel(p.status))}</strong></span>
            </div>
            <div class="public-actions">
              <button class="btn tiny primary" data-action="public-preview" data-id="${escAttr(p.id)}">只读预览</button>
              <a class="btn tiny" href="/api/knowledge/public/pages/${p.id.split("/").map(encodeURIComponent).join("/")}" target="_blank" rel="noopener">查看 JSON</a>
              ${state.pages.some((src) => src.id === p.id) ? `<button class="btn tiny" data-action="open-page" data-id="${escAttr(p.id)}">打开源页</button>` : ""}
              <button class="btn tiny danger" data-action="public-withdraw" data-id="${escAttr(p.id)}">撤回公开</button>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="card" style="grid-column:1/-1"><div class="empty-state">
        <div class="empty-icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.7" fill="none"/><path d="M3.5 12h17M12 3.5c2.6 2.4 4 5.3 4 8.5s-1.4 6.1-4 8.5c-2.6-2.4-4-5.3-4-8.5s1.4-6.1 4-8.5z" stroke="currentColor" stroke-width="1.7" fill="none"/></svg></div>
        <h2>还没有公开只读页面</h2>
        <p>公开只读是独立、匿名的投影：在知识页的「更多 → 发布为公开只读页」显式发布后，匿名调用方只能读取 /api/knowledge/public/* 下的快照，不会看到私有正本或范围外内容。</p>
        <div class="empty-actions"><a class="btn primary" href="#/pages">去知识页发布</a></div>
      </div></div>`;

  $("#view").innerHTML =
    pageHead({
      eyebrow: "PUBLIC READ-ONLY",
      title: "公开只读",
      sub: "显式发布到公开快照目录的匿名可读投影，独立于私有 bundle 与团队共享目录。",
      actions: `<span class="badge ${health.enabled ? "green" : "amber"}">${health.enabled ? "公开快照已启用" : "未启用"}</span><span class="badge">${pages.length} 个公开页</span>`,
    }) +
    (!health.enabled
      ? `<div class="banner warn"><span>⚠</span><div><strong>公开快照目录未配置：</strong>请为服务设置 <code>KNOWLEDGE_PUBLIC_DIR</code> 环境变量后重启，界面即可发布/撤回公开只读页。</div></div>`
      : `<div class="banner"><span>ⓘ</span><div>匿名读取入口：<code>GET /api/knowledge/public/health</code>、<code>GET /api/knowledge/public/pages</code>、<code>GET /api/knowledge/public/pages/:id</code>。快照有 60 秒缓存，发布/撤回后最多 60 秒对外生效。</div></div>`) +
    (state.publicError
      ? `<div class="banner error"><span>!</span><div><strong>读取公开快照失败：</strong>${esc(friendlyError(state.publicError))} <button class="btn tiny" data-action="reload-public" style="margin-left:8px">重试</button></div></div>`
      : "") +
    `<div class="public-grid">${cards}</div>`;
  const countEl = $("#nav-count-public");
  if (countEl) {
    countEl.textContent = String(pages.length);
    countEl.classList.toggle("hidden", pages.length === 0);
  }
}
async function showPublicView() {
  if (!state.publicHealth) {
    $("#view").innerHTML = `<div class="card"><div class="boot-splash"><div class="boot-spinner"></div><p>正在读取公开只读快照…</p></div></div>`;
  }
  try {
    const [health, pagesRes] = await Promise.all([knowledge.publicHealth(), knowledge.publicPages()]);
    if (state.route !== "public") return;
    state.publicHealth = health;
    state.publicPages = Array.isArray(pagesRes?.pages) ? pagesRes.pages : [];
    state.publicCount = state.publicPages.length;
    state.publicError = null;
  } catch (err) {
    if (state.route !== "public") return;
    state.publicError = err;
  }
  if (state.route === "public") renderPublicHtml();
}
async function openPublicPreview(id) {
  try {
    const res = await knowledge.publicPage(id);
    const p = res?.page || res || {};
    showModal({
      title: p.title || id,
      subtitle: `匿名投影 · ${id}`,
      wide: true,
      body: `<div class="markdown">${renderMarkdown(p.body || "", { resolveLink: () => ({ exists: false, id: "", title: "" }) })}</div>`,
      footer: `<span class="muted small">只读 · 来自 public 快照</span><span style="flex:1"></span><button class="btn ghost" data-modal-close>关闭</button>`,
    });
  } catch (err) {
    toastError(err);
  }
}

// ── Transfer view ───────────────────────────────────────────────────────────
function showTransferView() {
  const report = state.transferReport;
  $("#view").innerHTML =
    pageHead({
      eyebrow: "IMPORT / EXPORT",
      title: "导入导出",
      sub: "以 gzip bundle 导出或导入整个知识库；导入支持跳过已有页面或覆盖写入。",
    }) +
    `<div class="transfer-grid">
      <div class="card transfer-card">
        <h3>导出 bundle</h3>
        <p>下载一个 gzip 压缩的 bundle 包，包含所有知识页与附件元数据，可用于备份或迁移到另一套知库服务。</p>
        <div class="row">
          <a class="btn primary" href="${escAttr(knowledge.exportUrl)}" download="knowledge-bundle.tar.gz">↓ 下载导出包</a>
          <a class="btn ghost" href="/api/knowledge/export" target="_blank" rel="noopener">在新窗口打开</a>
        </div>
        <div class="field-hint">导出接口：<code>GET /api/knowledge/export</code>（application/gzip）。</div>
      </div>
      <div class="card transfer-card">
        <h3>导入 bundle</h3>
        <p>选择之前导出的 gzip bundle。导入完成后服务会自动重建索引并生成索引地图。</p>
        <div class="inline-form">
          <div class="field">
            <label for="import-file">bundle 文件</label>
            <div class="file-pick"><input id="import-file" type="file" accept=".gz,.tgz,.tar.gz,application/gzip" /></div>
          </div>
          <div class="field">
            <label for="import-mode">冲突处理模式</label>
            <select id="import-mode">
              <option value="skip">skip — 跳过已有页面（推荐）</option>
              <option value="overwrite">overwrite — 覆盖已有页面</option>
            </select>
            <span class="field-hint">overwrite 会替换同 ID 的已有知识页，请先确认已备份。</span>
          </div>
          <div class="row">
            <button class="btn primary" data-action="import-submit">开始导入</button>
            <span class="muted small">上传后不可撤销，请谨慎选择 overwrite。</span>
          </div>
        </div>
        ${
          report
            ? `<div><h4 class="section-title" style="margin:4px 0 7px">最近一次导入报告</h4><pre class="report-box">${esc(prettyJson(report))}</pre></div>`
            : ""
        }
      </div>
      <div class="card transfer-card" style="grid-column:1/-1">
        <h3>维护工具</h3>
        <p>导入导出之外，索引与维护动作也可以直接在这里触发；详细读数见「健康与索引」。</p>
        <div class="row">
          <button class="btn" data-action="reindex">重新索引</button>
          <button class="btn" data-action="generate-map">生成索引地图</button>
          <button class="btn" data-action="run-digest">运行维护摘要</button>
          <a class="btn ghost" href="#/health">查看健康与索引 →</a>
        </div>
      </div>
    </div>`;
}

// ── Global search ───────────────────────────────────────────────────────────
let searchTimer = null;
let searchSeq = 0;
function openSearch() {
  state.searchOpen = true;
}
function closeSearch() {
  state.searchOpen = false;
  const res = $("#search-results");
  if (res) res.classList.add("hidden");
}
function renderSearchResults() {
  const box = $("#search-results");
  if (!box) return;
  if (!state.searchOpen) {
    box.classList.add("hidden");
    return;
  }
  const q = state.searchQuery;
  if (!q) {
    box.innerHTML = `<div class="search-hint">输入关键词搜索标题、描述、标签与正文；回车打开第一条结果。</div>`;
    box.classList.remove("hidden");
    return;
  }
  if (!state.searchHits.length) {
    box.innerHTML = `<div class="search-empty">没有找到与「${esc(q)}」相关的知识页。</div>`;
    box.classList.remove("hidden");
    return;
  }
  box.innerHTML = state.searchHits
    .map((hit) => {
      const id = hit.id || hit.conceptId || "";
      const title = hit.title || id;
      const desc = hit.description || hit.snippet || "";
      return `<a class="search-result-item" href="#/pages?page=${encodeURIComponent(id)}" data-search-result>
        <div class="search-result-title">${esc(title)} ${trustBadge(hit.trust)} ${hit.stale ? `<span class="badge stale">过期</span>` : ""}</div>
        ${desc ? `<div class="search-result-desc">${esc(desc)}</div>` : ""}
        <div class="search-result-id">${esc(id)}</div>
      </a>`;
    })
    .join("");
  box.classList.remove("hidden");
}
async function performSearch(rawQuery) {
  const q = String(rawQuery || "").trim();
  const seq = ++searchSeq;
  state.searchQuery = q;
  if (!q) {
    state.searchHits = [];
    renderSearchResults();
    return;
  }
  openSearch();
  const box = $("#search-results");
  if (box) {
    box.innerHTML = `<div class="search-hint">正在搜索…</div>`;
    box.classList.remove("hidden");
  }
  try {
    const res = await knowledge.search(q, 15);
    if (seq !== searchSeq) return;
    state.searchHits = Array.isArray(res?.hits) ? res.hits : [];
    renderSearchResults();
  } catch (err) {
    if (seq !== searchSeq) return;
    if (box) {
      box.innerHTML = `<div class="search-empty">${esc(friendlyError(err))}</div>`;
      box.classList.remove("hidden");
    }
  }
}

// ── Global actions ──────────────────────────────────────────────────────────
let busy = false;
async function withBusy(fn, btn) {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    toastError(err);
  } finally {
    busy = false;
    if (btn && document.body.contains(btn)) btn.disabled = false;
  }
}

function openCreatePageModal(prefillId = "") {
  const types = state.types && state.types.length ? state.types : FALLBACK_TYPES;
  const body = `<form id="create-page-form" class="inline-form" autocomplete="off">
    <div class="field">
      <label for="new-title">标题 <span class="muted small">必填</span></label>
      <input id="new-title" name="title" placeholder="如：Tide 产品定位" />
    </div>
    <div class="meta-grid">
      <div class="field">
        <label for="new-type">类型</label>
        <select id="new-type" name="type">${types.map((t) => `<option value="${escAttr(t)}" ${t === "Note" ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
      </div>
      <div class="field">
        <label for="new-space">space 目录</label>
        <input id="new-space" name="space" value="notes" placeholder="如 product" />
      </div>
      <div class="field">
        <label for="new-id">自定义 ID（可选）</label>
        <input id="new-id" name="id" value="${escAttr(prefillId)}" placeholder="留空按 space + 标题生成" />
      </div>
    </div>
    <div class="field">
      <label for="new-description">描述</label>
      <input id="new-description" name="description" placeholder="一句话说明用途" />
    </div>
    <div class="field">
      <label for="new-body">正文（Markdown，可选）</label>
      <textarea id="new-body" name="body" rows="7" placeholder="留空会自动使用类型模板，例如 Concept 模板。"></textarea>
    </div>
    <div class="field-hint">创建后的页面默认是草稿、未审核；可在编辑器里继续编辑、审核并发布到 Feed / 公开只读。</div>
  </form>`;
  const modal = showModal({
    title: "新建知识页",
    subtitle: "页面以 Markdown 概念文件保存在当前 bundle，ID 决定它在目录与链接中的位置。",
    body,
    footer: `<button class="btn ghost" data-modal-close>取消</button><button class="btn primary" id="create-page-submit">创建并打开</button>`,
  });
  const submit = async () => {
    const form = modal.querySelector("#create-page-form");
    const title = form.querySelector('[name="title"]').value.trim();
    if (!title) {
      toast("请填写标题", "error");
      form.querySelector('[name="title"]').focus();
      return;
    }
    const btn = modal.querySelector("#create-page-submit");
    btn.disabled = true;
    try {
      const res = await knowledge.createPage({
        title,
        type: form.querySelector('[name="type"]').value,
        space: form.querySelector('[name="space"]').value.trim() || "notes",
        id: form.querySelector('[name="id"]').value.trim() || undefined,
        description: form.querySelector('[name="description"]').value.trim(),
        body: form.querySelector('[name="body"]').value,
      });
      closeModal();
      toast("知识页已创建", "success");
      await refreshCore({ silent: true });
      navigate("pages", { page: res.page.id });
    } catch (err) {
      toastError(err);
      btn.disabled = false;
    }
  };
  modal.querySelector("#create-page-submit").addEventListener("click", submit);
  modal.querySelector("#create-page-form").addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
  });
}

function openRenameModal() {
  const page = state.selectedPage;
  if (!page) return;
  const body = `<form id="rename-form" class="inline-form">
    <div class="field">
      <label>当前 ID</label>
      <input value="${escAttr(page.id)}" disabled />
    </div>
    <div class="field">
      <label for="rename-to">新 ID</label>
      <input id="rename-to" name="to" value="${escAttr(page.id)}" placeholder="如 product/overview" />
      <span class="field-hint">使用 / 分层；重命名会把概念文件移动到新路径。</span>
    </div>
    <label class="filter-check"><input type="checkbox" name="keepStub" checked /> 旧路径保留一个重定向存根（keepStub）</label>
  </form>`;
  const modal = showModal({
    title: "重命名 / 移动知识页",
    subtitle: "重命名后页面 ID 与链接路径会变化，请检查其他页面的引用。",
    body,
    footer: `<button class="btn ghost" data-modal-close>取消</button><button class="btn primary" id="rename-submit">确认重命名</button>`,
  });
  modal.querySelector("#rename-submit").addEventListener("click", async () => {
    const form = modal.querySelector("#rename-form");
    const to = form.querySelector('[name="to"]').value.trim();
    if (!to) {
      toast("请输入新 ID", "error");
      return;
    }
    if (to === page.id) {
      toast("新 ID 与当前 ID 相同", "info");
      return;
    }
    const btn = modal.querySelector("#rename-submit");
    btn.disabled = true;
    try {
      const res = await knowledge.renamePage(page.id, to, form.querySelector('[name="keepStub"]').checked);
      state.dirty = false;
      closeModal();
      toast("已重命名", "success");
      await refreshCore({ silent: true });
      navigate("pages", { page: res.page?.id || to });
    } catch (err) {
      toastError(err);
      btn.disabled = false;
    }
  });
}

async function handleBulk(action, el) {
  const ids = [...state.selectedIds];
  if (!ids.length) return;
  if (action === "bulk-tags") {
    const body = `<div class="field"><label for="bulk-tags-input">为 ${ids.length} 个页面设置标签</label><input id="bulk-tags-input" placeholder="逗号分隔，如 product, public" /></div><div class="field-hint" style="margin-top:6px">会替换这些页面已有的标签集合。</div>`;
    const modal = showModal({
      title: "批量设置标签",
      body,
      footer: `<button class="btn ghost" data-modal-close>取消</button><button class="btn primary" id="bulk-tags-submit">应用</button>`,
    });
    modal.querySelector("#bulk-tags-submit").addEventListener("click", async () => {
      const tags = splitCsv(modal.querySelector("#bulk-tags-input").value);
      const btn = modal.querySelector("#bulk-tags-submit");
      btn.disabled = true;
      try {
        await knowledge.bulk({ ids, action: "tags", tags });
        closeModal();
        state.selectedIds.clear();
        toast(`已更新 ${ids.length} 个页面的标签`, "success");
        await refreshCore({ silent: true });
        if (state.route === "pages") await reloadCurrentRoute();
      } catch (err) {
        toastError(err);
        btn.disabled = false;
      }
    });
    return;
  }
  await withBusy(async () => {
    let payload;
    if (action === "bulk-review") payload = { ids, action: "review" };
    else if (action === "bulk-status") payload = { ids, action: "status", status: el.dataset.status };
    else if (action === "bulk-publish") payload = { ids, action: "publish" };
    if (!payload) return;
    const report = await knowledge.bulk(payload);
    state.selectedIds.clear();
    toast(`批量操作完成：${ids.length} 个页面${report?.errors?.length ? `，${report.errors.length} 个失败` : ""}`, report?.errors?.length ? "error" : "success");
    await refreshCore({ silent: true });
    if (state.route === "pages") await reloadCurrentRoute();
  }, el);
}

async function handleAction(action, el, event) {
  switch (action) {
    case "toggle-sidebar":
      toggleSidebar();
      return;
    case "toggle-sidebar-mobile":
      toggleMobileSidebar();
      return;
    case "toggle-theme":
      toggleTheme();
      return;
    case "refresh-all":
      await withBusy(async () => {
        const spinEls = $$('[data-action="refresh-all"]');
        spinEls.forEach((b) => b.classList.add("spinning"));
        try {
          await refreshCore();
          await reloadCurrentRoute();
          toast("已刷新", "success", 2000);
        } finally {
          spinEls.forEach((b) => b.classList.remove("spinning"));
        }
      }, el);
      return;
    case "retry-page":
      if (state.selectedId) await loadPageIntoState(state.selectedId);
      return;
    case "reload-graph":
      await withBusy(() => showGraphView(), el);
      return;
    case "reload-feeds":
      state.feedsLoaded = false;
      await showFeedsView();
      return;
    case "reload-public":
      await showPublicView();
      return;
    case "new-page":
      openCreatePageModal();
      return;
    case "new-page-with-id":
      openCreatePageModal(el.dataset.id || "");
      return;
    case "open-page": {
      const id = el.dataset.id;
      if (id) requestOpenPage(id);
      return;
    }
    case "toggle-space": {
      const space = el.dataset.space;
      if (!space) return;
      if (state.collapsedSpaces.has(space)) state.collapsedSpaces.delete(space);
      else state.collapsedSpaces.add(space);
      renderPageListOnly();
      return;
    }
    case "bulk-clear":
      state.selectedIds.clear();
      renderPageListOnly();
      return;
    case "bulk-review":
    case "bulk-status":
    case "bulk-tags":
    case "bulk-publish":
      await handleBulk(action, el);
      return;
    case "save-page":
      await withBusy(() => saveDraft(), el);
      return;
    case "verify-page": {
      if (!state.selectedPage) return;
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        await knowledge.verifyPage(id);
        toast("已审核通过", "success");
        await refreshPageAndCore(id);
      }, el);
      return;
    }
    case "publish-page": {
      if (!state.selectedPage) return;
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        const res = await knowledge.publishPage(id);
        toast(res?.unchanged ? "共享副本已是最新" : "已发布到共享团队", "success");
        await refreshPageAndCore(id);
      }, el);
      return;
    }
    case "publish-public-page": {
      if (!state.selectedPage) return;
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        await knowledge.publishPublicPage(id);
        toast("已发布为公开只读页", "success");
        state.publicHealth = null;
        await refreshPageAndCore(id);
      }, el);
      return;
    }
    case "unpublish-public-page": {
      if (!state.selectedPage) return;
      const id = state.selectedId;
      const ok = await confirmDialog({ title: "撤回公开只读页？", message: `将删除「${id}」的匿名公开快照，匿名读取方将不再看到该页（最多 60 秒缓存后彻底生效）。`, confirmLabel: "撤回公开", danger: true });
      if (!ok) return;
      await withBusy(async () => {
        await knowledge.unpublishPublicPage(id);
        toast("已撤回公开只读页", "success");
        state.publicHealth = null;
      }, el);
      return;
    }
    case "rename-page":
      openRenameModal();
      return;
    case "delete-page": {
      if (!state.selectedPage) return;
      const id = state.selectedId;
      const ok = await confirmDialog({ title: "删除知识页？", message: `将永久删除「${id}」及其概念文件，此操作不可撤销。`, confirmLabel: "永久删除", danger: true });
      if (!ok) return;
      await withBusy(async () => {
        await knowledge.deletePage(id);
        state.dirty = false;
        clearPageState();
        toast("知识页已删除", "success");
        await refreshCore({ silent: true });
        navigate("pages");
      }, el);
      return;
    }
    case "set-editor-mode": {
      const mode = el.dataset.mode || "split";
      state.editorMode = mode;
      const card = $(".editor-card");
      if (card) {
        card.classList.remove("mode-edit", "mode-split", "mode-preview");
        card.classList.add(`mode-${mode}`);
      }
      $$(".editor-tab").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
      return;
    }
    case "md-insert": {
      const ta = $("#page-body-input");
      if (!ta) return;
      insertMarkdown(ta, el.dataset.kind || "bold");
      return;
    }
    case "add-link": {
      if (!state.selectedPage) return;
      const input = $("#add-link-input");
      const to = (input?.value || "").trim();
      if (!to) {
        toast("请输入目标页面 ID", "error");
        input?.focus();
        return;
      }
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        const res = await knowledge.addLink(id, to);
        applyPageResponse(res.page);
        await refreshCore({ silent: true });
        renderPagesView();
        toast("已插入链接", "success");
      }, el);
      return;
    }
    case "remove-link": {
      const to = el.dataset.to;
      if (!to || !state.selectedId) return;
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        const res = await knowledge.removeLink(id, to);
        applyPageResponse(res.page);
        await refreshCore({ silent: true });
        renderPagesView();
        toast("已移除链接", "success");
      }, el);
      return;
    }
    case "trigger-artifact-upload":
      $("#artifact-file")?.click();
      return;
    case "remove-artifact": {
      const sha = el.dataset.sha;
      if (!sha || !state.selectedPage || !state.selectedId) return;
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        await knowledge.removeArtifact(id, sha);
        await refreshPageAndCore(id);
        toast("已移除附件", "success");
      }, el);
      return;
    }
    case "run-compute": {
      if (!state.selectedPage) return;
      if (!(await ensureSaved())) return;
      const id = state.selectedId;
      await withBusy(async () => {
        const res = await knowledge.computeRun(id, {});
        const verdict = res?.verdict || res?.result?.verdict || "已记录";
        toast(`计算完成：${verdict}`, verdict === "failed" || verdict === "fail" ? "error" : "success");
        state.computeLatest = {
          verdict: res?.verdict,
          computation: state.draft?.computation || "",
          computedAt: res?.receipt?.computed_at || new Date().toISOString(),
          reason: res?.reason || null,
          receipt: res?.receipt || null,
        };
        const panel = $("#compute-panel");
        if (panel) panel.outerHTML = renderComputePanel();
        await refreshCore({ silent: true });
        const fresh = await knowledge.computeLatest(id).catch(() => null);
        if (fresh?.latest && state.selectedId === id) {
          state.computeLatest = fresh.latest;
          const p2 = $("#compute-panel");
          if (p2) p2.outerHTML = renderComputePanel();
        }
      }, el);
      return;
    }
    case "review-accept": {
      const id = el.dataset.id;
      await withBusy(async () => {
        await knowledge.reviewAccept(id);
        toast("已接受提名并提升信任档", "success");
        await refreshCore({ silent: true });
        renderReviewView();
      }, el);
      return;
    }
    case "review-ignore": {
      const id = el.dataset.id;
      const body = `<div class="field"><label for="ignore-reason">忽略原因（可选，但建议填写）</label><textarea id="ignore-reason" rows="3" placeholder="如：内容仍不完整，暂不进入审核队列"></textarea></div>`;
      const modal = showModal({
        title: "忽略审核提名",
        subtitle: id,
        body,
        footer: `<button class="btn ghost" data-modal-close>取消</button><button class="btn danger" id="ignore-submit">忽略该提名</button>`,
      });
      modal.querySelector("#ignore-submit").addEventListener("click", async () => {
        const reason = modal.querySelector("#ignore-reason").value.trim();
        const btn = modal.querySelector("#ignore-submit");
        btn.disabled = true;
        try {
          await knowledge.reviewIgnore(id, reason);
          closeModal();
          toast("已忽略该提名", "success");
          await refreshCore({ silent: true });
          renderReviewView();
        } catch (err) {
          toastError(err);
          btn.disabled = false;
        }
      });
      return;
    }
    case "verify-id": {
      const id = el.dataset.id;
      await withBusy(async () => {
        await knowledge.verifyPage(id);
        toast("已审核通过", "success");
        await refreshCore({ silent: true });
        if (state.route === "review") renderReviewView();
        else if (state.route === "pages" && state.selectedId === id) await refreshPageAndCore(id);
      }, el);
      return;
    }
    case "health-filter":
      state.healthFilter = el.dataset.filter || "all";
      renderHealthHtml();
      return;
    case "reindex":
      await withBusy(async () => {
        const res = await knowledge.reindex();
        toast(`索引已重建${res?.indexed != null ? `（${res.indexed} 页）` : ""}`, "success");
        await refreshCore({ silent: true });
        if (state.route === "health") await showHealthView();
      }, el);
      return;
    case "generate-map":
      await withBusy(async () => {
        const res = await knowledge.map();
        state.mapResult = res;
        toast("索引地图已生成", "success");
        await refreshCore({ silent: true });
        if (state.route === "health") await showHealthView();
        else if (state.route === "transfer") showTransferView();
      }, el);
      return;
    case "run-digest":
      await withBusy(async () => {
        const res = await knowledge.digestRun();
        toast(res?.skipped ? "已有摘要任务在运行或未到周期" : "维护摘要已生成", "success");
        await refreshCore({ silent: true });
        if (state.route === "health") await showHealthView();
      }, el);
      return;
    case "graph-zoom-in":
      zoomGraph(0.82);
      return;
    case "graph-zoom-out":
      zoomGraph(1.22);
      return;
    case "graph-reset":
      state.graphVb = { x: 0, y: 0, w: 1000, h: 640 };
      applyGraphViewBox();
      return;
    case "feed-new":
      openFeedModal(null);
      return;
    case "feed-edit": {
      const feed = (state.feeds || []).find((f) => f.id === el.dataset.id);
      if (feed) openFeedModal(feed);
      return;
    }
    case "feed-disable": {
      const id = el.dataset.id;
      await withBusy(async () => {
        await knowledge.feedDisable(id);
        toast("Feed 已停用", "success");
        await showFeedsView();
      }, el);
      return;
    }
    case "feed-enable": {
      const id = el.dataset.id;
      await withBusy(async () => {
        await knowledge.feedEnable(id);
        toast("Feed 已启用", "success");
        await showFeedsView();
      }, el);
      return;
    }
    case "feed-rotate": {
      const id = el.dataset.id;
      const ok = await confirmDialog({
        title: "轮换 Feed？",
        message: `将停用旧 Feed「${id}」并生成一个新 feedId。使用旧 ID 的调用方会立即失效，需要把新 ID 重新下发给调用方。`,
        confirmLabel: "轮换",
        danger: true,
      });
      if (!ok) return;
      await withBusy(async () => {
        const res = await knowledge.feedRotate(id);
        const newId = res?.newFeed?.id || res?.newFeed?.feedId || JSON.stringify(res?.newFeed || {});
        toast(`已轮换：新 feedId = ${newId}`, "success", 6000);
        await showFeedsView();
      }, el);
      return;
    }
    case "feed-delete": {
      const id = el.dataset.id;
      const ok = await confirmDialog({ title: "删除 Feed？", message: `将永久删除 Feed「${id}」，使用该 feedId 的调用方会立即失去访问权限。`, confirmLabel: "永久删除", danger: true });
      if (!ok) return;
      await withBusy(async () => {
        await knowledge.feedDelete(id);
        toast("Feed 已删除", "success");
        await showFeedsView();
      }, el);
      return;
    }
    case "public-preview":
      await openPublicPreview(el.dataset.id);
      return;
    case "public-withdraw": {
      const id = el.dataset.id;
      const ok = await confirmDialog({ title: "撤回公开只读页？", message: `将删除「${id}」的公开快照，匿名读取方将不再看到该页（最多 60 秒缓存后彻底生效）。`, confirmLabel: "撤回公开", danger: true });
      if (!ok) return;
      await withBusy(async () => {
        await knowledge.unpublishPublicPage(id);
        toast("已撤回公开只读页", "success");
        state.publicHealth = null;
        await showPublicView();
        await refreshCore({ silent: true });
      }, el);
      return;
    }
    case "import-submit": {
      const fileInput = $("#import-file");
      const file = fileInput?.files?.[0];
      if (!file) {
        toast("请先选择一个 gzip bundle 文件", "error");
        return;
      }
      const mode = $("#import-mode")?.value || "skip";
      if (mode === "overwrite") {
        const ok = await confirmDialog({ title: "确认覆盖导入？", message: "overwrite 模式会替换同 ID 的已有知识页，请确认已经备份当前数据。", confirmLabel: "覆盖导入", danger: true });
        if (!ok) return;
      }
      await withBusy(async () => {
        const report = await knowledge.importBundle(file, mode);
        state.transferReport = report;
        toast("导入完成", "success");
        await refreshCore({ silent: true });
        showTransferView();
      }, el);
      return;
    }
    case "copy-text": {
      const text = el.dataset.text || "";
      try {
        await navigator.clipboard.writeText(text);
        toast("已复制到剪贴板", "success", 1800);
      } catch {
        toast("复制失败，请手动复制", "error");
      }
      return;
    }
    default:
      return;
  }
}

function insertMarkdown(textarea, kind) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const value = textarea.value;
  const selected = value.slice(start, end);
  let next = null;
  let cursorOffset = 0;
  const wrap = (left, right, placeholder) => {
    const inner = selected || placeholder;
    next = value.slice(0, start) + left + inner + right + value.slice(end);
    cursorOffset = start + left.length + inner.length;
  };
  switch (kind) {
    case "heading": {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      next = value.slice(0, lineStart) + "## " + value.slice(lineStart);
      cursorOffset = start + 3;
      break;
    }
    case "bold":
      wrap("**", "**", "粗体文本");
      break;
    case "italic":
      wrap("*", "*", "斜体文本");
      break;
    case "code":
      wrap("`", "`", "code");
      break;
    case "link":
      wrap("[", "](目标ID.md)", "链接标题");
      break;
    case "quote": {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      next = value.slice(0, lineStart) + "> " + value.slice(lineStart) + (selected ? "" : "引用内容");
      cursorOffset = next.length;
      break;
    }
    case "list": {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      next = value.slice(0, lineStart) + "- " + value.slice(lineStart) + (selected ? "" : "列表项");
      cursorOffset = next.length;
      break;
    }
    case "hr": {
      const before = value.slice(0, start);
      const prefix = before.endsWith("\n") || before === "" ? "" : "\n";
      next = value.slice(0, start) + prefix + "\n---\n" + value.slice(end);
      cursorOffset = start + prefix.length + 5;
      break;
    }
    default:
      return;
  }
  textarea.value = next;
  textarea.focus();
  textarea.setSelectionRange(cursorOffset, cursorOffset);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function updateDraftField(el) {
  if (!state.draft) return;
  const key = el.dataset.draft;
  if (!key) return;
  if (key === "tagsText") state.draft.tagsText = el.value;
  else state.draft[key] = el.value;
  updateDirtyDom();
  if (key === "body") {
    const prev = $("#md-preview");
    if (prev) prev.innerHTML = renderMarkdown(state.draft.body || "", { resolveLink });
  }
}

async function uploadArtifacts(files) {
  if (!state.selectedPage || !state.selectedId) return;
  const id = state.selectedId;
  if (state.dirty) {
    const ok = await ensureSaved();
    if (!ok) return;
  }
  const list = Array.from(files || []);
  if (!list.length) return;
  const btn = $("#artifact-dropzone");
  await withBusy(async () => {
    if (btn) btn.textContent = `正在上传 ${list.length} 个附件…`;
    const added = [];
    for (const file of list) {
      const res = await knowledge.uploadArtifact(file);
      const ref = res?.artifact || res;
      if (ref) added.push(ref);
    }
    const current = normalizeArtifacts(state.selectedPage.frontmatter?.artifacts ?? state.selectedPage.artifacts);
    const existing = new Set(current.map((a) => a.sha256));
    const merged = [...current, ...added.filter((a) => a && !existing.has(a.sha256))];
    await knowledge.attachArtifacts(id, merged);
    await refreshPageAndCore(id);
    toast(`已上传 ${added.length} 个附件`, "success");
  }, null);
  if (btn) btn.textContent = "点击上传附件（可多选）";
}

// ── Event wiring ────────────────────────────────────────────────────────────
function handleGlobalClick(event) {
  if (!event.target.closest("#global-search")) closeSearch();

  const missing = event.target.closest(".missing-link");
  if (missing) {
    event.preventDefault();
    openCreatePageModal(missing.dataset.createPage || "");
    return;
  }
  if (event.target.closest("[data-select-id]")) return;

  const actionEl = event.target.closest("[data-action]");
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (!action) return;
    event.preventDefault();
    const details = actionEl.closest("details.menu");
    if (details) details.removeAttribute("open");
    handleAction(action, actionEl, event).catch(toastError);
    return;
  }
  const result = event.target.closest("[data-search-result]");
  if (result) {
    closeSearch();
  }
}

function handleViewInput(event) {
  const t = event.target;
  if (!(t instanceof HTMLElement)) return;
  if (t.dataset.draft) {
    updateDraftField(t);
    return;
  }
  if (t.dataset.filter) {
    const key = t.dataset.filter;
    state.filters[key] = t.type === "checkbox" ? t.checked : t.value;
    renderPageListOnly();
    return;
  }
  if (t.hasAttribute("data-graph-query")) {
    filterGraphNodes(t.value);
  }
}

function handleViewChange(event) {
  const t = event.target;
  if (!(t instanceof HTMLElement)) return;
  if (t.dataset.selectId) {
    if (t.checked) state.selectedIds.add(t.dataset.selectId);
    else state.selectedIds.delete(t.dataset.selectId);
    renderBulkBar();
    return;
  }
  if (t.dataset.filter) {
    const key = t.dataset.filter;
    state.filters[key] = t.type === "checkbox" ? t.checked : t.value;
    renderPageListOnly();
    return;
  }
  if (t.dataset.draft) {
    updateDraftField(t);
    return;
  }
  if (t.hasAttribute("data-artifact-file")) {
    if (t.files && t.files.length) {
      uploadArtifacts(t.files).finally(() => {
        t.value = "";
      });
    }
  }
}

function bindGlobalEvents() {
  document.addEventListener("click", handleGlobalClick);
  const view = $("#view");
  view.addEventListener("input", handleViewInput);
  view.addEventListener("change", handleViewChange);

  // Drag & drop upload on the artifact dropzone
  view.addEventListener("dragover", (e) => {
    const dz = e.target.closest("#artifact-dropzone");
    if (!dz) return;
    e.preventDefault();
    dz.classList.add("dragging");
  });
  view.addEventListener("dragleave", (e) => {
    const dz = e.target.closest("#artifact-dropzone");
    if (!dz) return;
    dz.classList.remove("dragging");
  });
  view.addEventListener("drop", (e) => {
    const dz = e.target.closest("#artifact-dropzone");
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove("dragging");
    if (e.dataTransfer?.files?.length) uploadArtifacts(e.dataTransfer.files);
  });

  // Global search
  const input = $("#global-search-input");
  const box = $("#search-results");
  if (input) {
    input.addEventListener("input", () => {
      openSearch();
      clearTimeout(searchTimer);
      const value = input.value;
      searchTimer = setTimeout(() => performSearch(value), 200);
    });
    input.addEventListener("focus", () => {
      openSearch();
      if (!state.searchQuery) {
        performSearch(input.value);
      } else {
        renderSearchResults();
      }
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        if (state.searchHits.length) {
          e.preventDefault();
          const first = state.searchHits[0];
          const id = first.id || first.conceptId;
          closeSearch();
          input.blur();
          requestOpenPage(id);
        }
      } else if (e.key === "Escape") {
        closeSearch();
        input.blur();
      }
    });
  }
  if (box) {
    box.addEventListener("mousedown", (e) => {
      // Keep input focus from re-opening dropdown when clicking a result.
      if (e.target.closest("[data-search-result]")) e.preventDefault();
    });
  }

  // Hash routing
  window.addEventListener("hashchange", () => {
    onHashChange().catch(toastError);
  });

  // Escape / shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("#modal-root").classList.contains("hidden")) {
        closeModal();
        return;
      }
      if (state.searchOpen) {
        closeSearch();
        return;
      }
      if ($("#app-shell").classList.contains("sidebar-open")) {
        closeMobileSidebar();
        return;
      }
    }
    const target = e.target;
    const typing = target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
    if (e.key === "/" && !typing && $("#modal-root").classList.contains("hidden")) {
      const searchInput = $("#global-search-input");
      if (searchInput) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      if (state.route === "pages" && state.selectedPage && $("#modal-root").classList.contains("hidden")) {
        e.preventDefault();
        if (state.dirty) withBusy(() => saveDraft(), $('[data-action="save-page"]'));
      }
      return;
    }
    if (e.key === "Enter" && target instanceof HTMLElement && target.matches('[role="button"][data-action="open-page"]')) {
      e.preventDefault();
      target.click();
    }
  });

  // Sidebar collapse on mobile scrim
  $("#sidebar-scrim")?.addEventListener("click", closeMobileSidebar);

  // Navigation anchors: close mobile sidebar on click
  $("#nav")?.addEventListener("click", (e) => {
    if (e.target.closest("a.nav-item")) closeMobileSidebar();
  });

  // Unsaved changes guard on unload
  window.addEventListener("beforeunload", (e) => {
    if (state.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

async function boot() {
  initTheme();
  initSidebar();
  bindGlobalEvents();
  await refreshCore();
  if (!location.hash) {
    history.replaceState(null, "", "#/overview");
  }
  const parsed = parseHash();
  if (!ROUTES[parsed.route]) {
    history.replaceState(null, "", "#/overview");
    parsed.route = "overview";
    parsed.params = {};
  }
  state.currentHash = location.hash || "#/overview";
  await applyRoute(parsed);
}

boot().catch((err) => {
  const view = $("#view");
  if (view) {
    view.innerHTML = `<div class="card"><div class="empty-state">
      <div class="empty-icon" style="background:var(--red-soft);border-color:var(--red-line);color:var(--red)">!</div>
      <h2>知库工作台启动失败</h2><p>${esc(err?.message || String(err))}</p>
      <div class="empty-actions"><button class="btn primary" onclick="location.reload()">重新加载</button></div>
    </div></div>`;
  }
  toastError(err);
});