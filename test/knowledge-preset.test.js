import test from "node:test";
import assert from "node:assert/strict";
import { getKnowledgePreset, assertCreateAllowed, assertFeedAllowed } from "../src/core/knowledge-preset.js";

test("knowledge presets drive type whitelist and public ACL", () => {
  assert.equal(getKnowledgePreset("agent-work").types.includes("Attested Computation"), false);
  const blocked = assertCreateAllowed("agent-work", {type: "Attested Computation"});
  assert.equal(blocked.error, "preset_forbidden");
  assert.deepEqual(blocked.allowedTypes, ["Decision", "Howto", "Reference", "Note"]);
  assert.equal(assertCreateAllowed("knowledge-curation", {type: "Attested Computation"}), null);
  assert.equal(assertCreateAllowed("agent-work", {type: "Note", visibility: "public"})?.reason, "public visibility not allowed in preset 'agent-work'");
});

test("knowledge presets drive feed and review/freshness policy", () => {
  assert.equal(getKnowledgePreset("knowledge-curation").feed.curated, true);
  assert.equal(getKnowledgePreset("knowledge-curation").review.autoPropose, true);
  assert.equal(getKnowledgePreset("knowledge-curation").freshness.staleAfterDays, 90);
  assert.equal(getKnowledgePreset("episodic-trace").feed.enabled, false);
  assert.equal(assertFeedAllowed("episodic-trace")?.reason, "feed disabled");
});

// ── 兼容契约：未声明预设 = 不拦 ─────────────────────────────────────────────
//
// HTTP 写路径一直是这么做的（`presetOf()` 未声明返回 null，调用方
// `preset ? gate(...) : null` 整块跳过）。但核心闸函数本身没有这条语义：
// `getKnowledgePreset(undefined)` 静默回退到 agent-work，于是任何漏传 preset
// 的调用方都被 agent-work 的白名单约束——与声明的契约相反（2026-12-19 实测：
// `assertCreateAllowed(undefined,{type:"Whatever"})` 返回 preset_forbidden）。
// 兼容契约必须在闸函数自己身上成立，不能只靠调用方记得加守卫。
test("undeclared preset never blocks (compat contract lives in the gate, not the caller)", () => {
  for (const undeclared of [undefined, null, "", "   "]) {
    assert.equal(assertCreateAllowed(undeclared, {type: "Whatever"}), null,
      `未声明预设（${JSON.stringify(undeclared)}）必须放行任意类型`);
    assert.equal(assertCreateAllowed(undeclared, {type: "Note", visibility: "public"}), null,
      `未声明预设（${JSON.stringify(undeclared)}）必须放行公开可见性`);
    assert.equal(assertFeedAllowed(undeclared), null,
      `未声明预设（${JSON.stringify(undeclared)}）必须放行 feed`);
  }
});

// 负例：声明了就必须生效——否则上一条会退化成「闸永远不拦」。
test("a declared preset still enforces its whitelist (negative arm)", () => {
  assert.equal(assertCreateAllowed("agent-work", {type: "Whatever"})?.error, "preset_forbidden");
  assert.equal(assertCreateAllowed("agent-work", {type: "Note", visibility: "public"})?.error, "preset_forbidden");
  assert.equal(assertFeedAllowed("episodic-trace")?.error, "preset_forbidden");
});
