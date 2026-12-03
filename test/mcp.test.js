import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleRpc } from "../src/mcp/index.js";
import { configureKnowledge, createConcept } from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-mcp-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  createConcept({ id: "notes/mcp", type: "Reference", title: "MCP refunds", body: "refunds within thirty days" });
}

test("tools/list exposes only read-only tools", () => {
  const reply = handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const names = reply.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["read_feed_page", "read_page", "search_feed", "search_knowledge"]);
});

test("search_knowledge and read_page answer over stdio protocol", () => {
  setup();
  const search = handleRpc({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "search_knowledge", arguments: { query: "refund" } },
  });
  assert.match(search.result.content[0].text, /notes\/mcp/);

  const read = handleRpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "read_page", arguments: { id: "notes/mcp" } },
  });
  assert.match(read.result.content[0].text, /thirty days/);
});
