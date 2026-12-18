// MCP-side preset gate. fd-knowledge's MCP face is read-only; this helper is
// used by write-capable hosts (REST/portal) before they call the core store,
// so a preset can forbid a type or a public projection without changing the
// on-disk truth.

import { assertCreateAllowed, assertFeedAllowed, getKnowledgePreset } from "../core/knowledge-preset.js";

/** @param {string|undefined} presetId */
export function knowledgePresetFor(presetId) {
  return getKnowledgePreset(presetId ?? process.env.FD_KNOWLEDGE_PROFILE ?? "agent-work");
}

/** @param {string|undefined} presetId @param {{type?:string,visibility?:string}} input */
export function assertKnowledgeMcpCreate(presetId, input) {
  return assertCreateAllowed(presetId ?? process.env.FD_KNOWLEDGE_PROFILE ?? "agent-work", input);
}

/** @param {string|undefined} presetId */
export function assertKnowledgeMcpFeed(presetId) {
  return assertFeedAllowed(presetId ?? process.env.FD_KNOWLEDGE_PROFILE ?? "agent-work");
}
