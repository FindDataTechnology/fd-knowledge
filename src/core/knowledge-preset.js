// Knowledge preset policy: type whitelist, audience ACL, feed and review flags.
// Shapes are intentionally small so fd-knowledge can call it without importing
// a memory service; defaults preserve the legacy behavior.

export const KNOWLEDGE_PRESETS = {
  "agent-work": {
    types: ["Decision", "Howto", "Reference", "Note"],
    audience: "team",
    allowPublic: false,
    feed: {enabled: true, mode: "ro", maxSlices: 10, curated: false},
    review: {enabled: false, autoPropose: false, cooldownDays: 0},
    freshness: {enabled: false, staleAfterDays: 0},
    citations: {enabled: true, autoRecord: true, reviewThreshold: null, entityLinking: false},
  },
  "knowledge-curation": {
    types: ["Decision", "Howto", "Tutorial", "Reference", "Explanation", "Note", "MOC", "Runbook", "Index", "Attested Computation", "Source"],
    audience: "public",
    allowPublic: true,
    feed: {enabled: true, mode: "ro", maxSlices: 50, curated: true},
    review: {enabled: true, autoPropose: true, cooldownDays: 7},
    freshness: {enabled: true, staleAfterDays: 90},
    citations: {enabled: true, autoRecord: true, reviewThreshold: 5, entityLinking: false},
  },
  "episodic-trace": {
    types: ["Note"],
    audience: "private",
    allowPublic: false,
    feed: {enabled: false, mode: "ro", maxSlices: 0, curated: false},
    review: {enabled: false, autoPropose: false, cooldownDays: 0},
    freshness: {enabled: false, staleAfterDays: 0},
    citations: {enabled: false, autoRecord: false, reviewThreshold: null, entityLinking: false},
  },
  "graph-rag": {
    types: ["Reference", "Explanation", "Note", "Attested Computation"],
    audience: "team",
    allowPublic: false,
    feed: {enabled: true, mode: "rw", maxSlices: 20, curated: false},
    review: {enabled: true, autoPropose: false, cooldownDays: 14},
    freshness: {enabled: true, staleAfterDays: 180},
    citations: {enabled: true, autoRecord: true, reviewThreshold: 3, entityLinking: true},
  },
  "vector-only": {
    types: ["Note"],
    audience: "private",
    allowPublic: false,
    feed: {enabled: false, mode: "ro", maxSlices: 0, curated: false},
    review: {enabled: false, autoPropose: false, cooldownDays: 0},
    freshness: {enabled: false, staleAfterDays: 0},
    citations: {enabled: false, autoRecord: false, reviewThreshold: null, entityLinking: false},
  },
};

export function getKnowledgePreset(id) {
  return KNOWLEDGE_PRESETS[id] ?? KNOWLEDGE_PRESETS["agent-work"];
}

/** 未声明预设（undefined/null/空白串）＝不启用闸——兼容契约的唯一判据处。
 *
 * 为什么放在闸函数自己身上而不是调用方：HTTP 写路径一路上都是
 * `preset ? gate(...) : null`（`presetOf()` 未声明返回 null），但核心闸函数
 * 没有这条语义——`getKnowledgePreset(undefined)` 静默回退到 agent-work，于是
 * 任何漏传 preset 的调用方都被 agent-work 的白名单约束。2026-12-19 线上实测：
 * `assertCreateAllowed(undefined,{type:"Whatever"})` 返回 preset_forbidden，
 * 与声明的兼容契约「未声明预设 = 不拦」相反。契约必须在闸里成立，不能只靠
 * 每个调用方记得加守卫（MCP helper 的 `?? "agent-work"` 就是漏的一处）。 */
function isUndeclared(presetId) {
  return presetId === undefined || presetId === null || String(presetId).trim() === "";
}

export function assertCreateAllowed(presetId, input) {
  if (isUndeclared(presetId)) return null;
  const preset = getKnowledgePreset(presetId);
  const type = input.type ?? "Note";
  if (!preset.types.includes(type)) {
    return {
      error: "preset_forbidden", preset: presetId, operation: "knowledge_create",
      reason: `type '${type}' not allowed in preset '${presetId}'`, allowedTypes: preset.types,
    };
  }
  if (input.visibility === "public" && !preset.allowPublic) {
    return {
      error: "preset_forbidden", preset: presetId, operation: "knowledge_create",
      reason: `public visibility not allowed in preset '${presetId}'`, allowedAudience: preset.audience,
    };
  }
  return null;
}

export function assertFeedAllowed(presetId) {
  if (isUndeclared(presetId)) return null;
  const preset = getKnowledgePreset(presetId);
  return preset.feed.enabled ? null : {
    error: "preset_forbidden", preset: presetId, operation: "knowledge_feed_create", reason: "feed disabled",
  };
}
