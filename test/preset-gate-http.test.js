import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";

// End-to-end gate test: drive the REST write routes and assert the preset闸
// actually refuses/allows at the HTTP boundary (not just the helper).

async function boot() {
  const data = mkdtempSync(join(tmpdir(), "fdk-preset-gate-"));
  process.env.KNOWLEDGE_DATA_DIR = data;
  process.env.DB_PATH = join(data, "knowledge.db");
  const { configureKnowledge } = await import("../src/core/knowledge-store.js");
  const { createNodeSqlitePort } = await import("../src/ports/index.js");
  configureKnowledge({knowledgeDir: join(data, "knowledge"), storagePort: createNodeSqlitePort(join(data, "knowledge.db"))});
  const { registerKnowledgeRoutes } = await import("../src/http/index.js");
  const express = (await import("express")).default;
  const app = express();
  app.use(express.json());
  registerKnowledgeRoutes({ app, humanActor: () => "human:test" });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    data,
    port,
    close: async () => { await new Promise((r) => server.close(r)); rmSync(data, {recursive: true, force: true}); },
  };
}

async function post(port, path, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: {"content-type": "application/json", ...headers},
    body: JSON.stringify(body),
  });
  return {status: res.status, json: await res.json()};
}

test("knowledge REST write path enforces the preset gate", async () => {
  const s = await boot();
  try {
    const agent = {"x-fd-knowledge-preset": "agent-work"};
    const curator = {"x-fd-knowledge-preset": "knowledge-curation"};

    // agent-work: Note allowed, Attested Computation refused with allowlist
    const ok = await post(s.port, "/api/knowledge/pages", {title: "n1", type: "Note", body: "b"}, agent);
    assert.equal(ok.status, 201);
    const refused = await post(s.port, "/api/knowledge/pages", {title: "n2", type: "Attested Computation", body: "b"}, agent);
    assert.equal(refused.status, 403);
    assert.equal(refused.json.error, "preset_forbidden");
    assert.deepEqual(refused.json.allowedTypes, ["Decision", "Howto", "Reference", "Note"]);

    // knowledge-curation: the same type is allowed
    const allowed = await post(s.port, "/api/knowledge/pages", {title: "n3", type: "Attested Computation", body: "b"}, curator);
    assert.equal(allowed.status, 201);

    // public publish refused under agent-work
    const pubRefused = await post(s.port, "/api/knowledge/pages/n1/publish-public", {}, agent);
    assert.equal(pubRefused.status, 403);
    assert.equal(pubRefused.json.operation, "knowledge_publish_public");

    // feed creation refused under episodic-trace
    const feedRefused = await post(s.port, "/api/knowledge/feeds", {id: "f1", label: "l", slice: {}}, {"x-fd-knowledge-preset": "episodic-trace"});
    assert.equal(feedRefused.status, 403);
    assert.equal(feedRefused.json.reason, "feed disabled");
  } finally {
    await s.close();
  }
});
