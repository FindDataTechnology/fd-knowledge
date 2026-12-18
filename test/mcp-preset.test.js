import test from "node:test";
import assert from "node:assert/strict";
import { assertKnowledgeMcpCreate, assertKnowledgeMcpFeed } from "../src/mcp/preset.js";

test("knowledge MCP gate is preset-aware", () => {
  assert.equal(assertKnowledgeMcpCreate("agent-work", {type: "Note"}), null);
  assert.equal(assertKnowledgeMcpCreate("agent-work", {type: "Attested Computation"})?.error, "preset_forbidden");
  assert.equal(assertKnowledgeMcpCreate("knowledge-curation", {type: "Attested Computation"}), null);
  assert.equal(assertKnowledgeMcpFeed("episodic-trace")?.reason, "feed disabled");
});
