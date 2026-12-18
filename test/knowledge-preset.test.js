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
