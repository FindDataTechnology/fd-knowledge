// MCP-side preset gate. fd-knowledge's MCP face is read-only; this helper is
// used by write-capable hosts (REST/portal) before they call the core store,
// so a preset can forbid a type or a public projection without changing the
// on-disk truth.
//
// 兼容契约（与 src/core/knowledge-preset.js 同一判据）：未声明预设＝不启用闸。
// 此前这里写的是 `presetId ?? process.env.FD_KNOWLEDGE_PROFILE ?? "agent-work"`
// ——把「未声明」静默变成 agent-work，于是不配置预设的部署反而被 agent-work 的
// 白名单拦（2026-12-19 线上实测）。默认预设只能由配置明确给出，不能由缺省补。

import { assertCreateAllowed, assertFeedAllowed, getKnowledgePreset } from "../core/knowledge-preset.js";

/**
 * 生效的预设 id：显式参数 > 环境配置 > 未声明（null）。
 * 未声明时返回 null，下游 `?? "agent-work"` 式的兜底不再发生。
 * @param {string|undefined} presetId
 */
export function declaredPresetId(presetId) {
  const fromEnv = process.env.FD_KNOWLEDGE_PROFILE;
  for (const candidate of [presetId, fromEnv]) {
    if (candidate === undefined || candidate === null) continue;
    const v = String(candidate).trim();
    if (v) return v;
  }
  return null;
}

/** @param {string|undefined} presetId */
export function knowledgePresetFor(presetId) {
  const id = declaredPresetId(presetId);
  // 未声明：返回 agent-work 的**形状**供只读展示用，但调用方必须先用
  // assert* 判过闸——闸本身对未声明是放行的，这里的形状不作约束依据。
  return getKnowledgePreset(id ?? "agent-work");
}

/** @param {string|undefined} presetId @param {{type?:string,visibility?:string}} input */
export function assertKnowledgeMcpCreate(presetId, input) {
  return assertCreateAllowed(declaredPresetId(presetId), input);
}

/** @param {string|undefined} presetId */
export function assertKnowledgeMcpFeed(presetId) {
  return assertFeedAllowed(declaredPresetId(presetId));
}
