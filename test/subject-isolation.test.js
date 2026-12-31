// us-mkf-subject-isolation — no universal local identity (2026-12-31).
//
// Measured defect: with AUTH_MODE !== forward_auth, `defaultHumanActor` always
// returned `"human:local"`. Every REST write on a developer machine was
// attributed to that super-identity, so team/role boundaries did not exist.
// Contract: an unconfigured local machine MUST return 401 and write no page;
// an explicitly configured identity (FD_KNOWLEDGE_LOCAL_ACTOR, or forwarded
// req.user) is required. Two distinct subjects get distinct actor attribution
// and scoped visibility.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createKnowledgeApp } from "../src/http/server.js";
import { registerKnowledgeRoutes } from "../src/http/index.js";
import { configureKnowledge, getConcept } from "../src/core/knowledge-store.js";
import { createNodeSqlitePort } from "../src/ports/index.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-subj-"));
  configureKnowledge({
    knowledgeDir: path.join(root, "knowledge"),
    storagePort: createNodeSqlitePort(path.join(root, "index.db")),
  });
  return root;
}

async function boot({ actor, identify = false } = {}) {
  const app = express();
  app.use(express.json());
  if (identify) {
    app.use((req, _res, next) => {
      const email = req.headers["x-test-user"];
      if (email) req.user = { email: String(email), groups: [] };
      next();
    });
  }
  registerKnowledgeRoutes({ app, humanActor: actor });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("unconfigured local identity: writes return 401 and no page lands", async () => {
  const prevAuth = process.env.AUTH_MODE;
  const prevActor = process.env.FD_KNOWLEDGE_LOCAL_ACTOR;
  delete process.env.FD_KNOWLEDGE_LOCAL_ACTOR;
  process.env.AUTH_MODE = "local"; // explicitly not forward_auth
  setup();
  try {
    const { base, close } = await boot();
    try {
      const res = await fetch(`${base}/api/knowledge/pages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "notes/anonymous", type: "Note", title: "Anonymous", body: "must not land" }),
      });
      assert.equal(res.status, 401, "an unconfigured local writer must be refused");
      assert.equal((await res.json()).code, "unauthenticated");
      assert.equal(getConcept("notes/anonymous"), null, "no page may be written");
      const verify = await fetch(`${base}/api/knowledge/pages/notes/anonymous/verify`, { method: "POST" });
      assert.equal(verify.status, 401);
    } finally {
      await close();
    }
  } finally {
    if (prevAuth === undefined) delete process.env.AUTH_MODE; else process.env.AUTH_MODE = prevAuth;
    if (prevActor === undefined) delete process.env.FD_KNOWLEDGE_LOCAL_ACTOR; else process.env.FD_KNOWLEDGE_LOCAL_ACTOR = prevActor;
  }
});

test("FD_KNOWLEDGE_LOCAL_ACTOR provides an explicit local identity, recorded on the page", async () => {
  const prevAuth = process.env.AUTH_MODE;
  const prevActor = process.env.FD_KNOWLEDGE_LOCAL_ACTOR;
  process.env.AUTH_MODE = "local";
  process.env.FD_KNOWLEDGE_LOCAL_ACTOR = "human:alice@example.com";
  setup();
  try {
    const { base, close } = await boot();
    try {
      const res = await fetch(`${base}/api/knowledge/pages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "notes/alice", type: "Note", title: "Alice private", body: "confidential" }),
      });
      assert.equal(res.status, 201);
      const page = getConcept("notes/alice");
      assert.equal(page.frontmatter.generated?.by, "human:alice@example.com", "the declared identity must be attributed, not human:local");
    } finally {
      await close();
    }
  } finally {
    if (prevAuth === undefined) delete process.env.AUTH_MODE; else process.env.AUTH_MODE = prevAuth;
    if (prevActor === undefined) delete process.env.FD_KNOWLEDGE_LOCAL_ACTOR; else process.env.FD_KNOWLEDGE_LOCAL_ACTOR = prevActor;
  }
});

test("two forwarded subjects have separate actor attribution and private page visibility", async () => {
  setup();
  const { base, close } = await boot({ identify: true });
  try {
    const alice = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "alice@example.com" },
      body: JSON.stringify({ id: "notes/alice-private", type: "Note", title: "Alice private ledger", body: "audit balance 42" }),
    });
    assert.equal(alice.status, 201);
    assert.equal(getConcept("notes/alice-private").frontmatter.generated?.by, "human:alice@example.com");

    const bob = await fetch(`${base}/api/knowledge/pages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "bob@example.com" },
      body: JSON.stringify({ id: "notes/bob-private", type: "Note", title: "Bob private ledger", body: "audit balance 42" }),
    });
    assert.equal(bob.status, 201);
    assert.equal(getConcept("notes/bob-private").frontmatter.generated?.by, "human:bob@example.com");

    // Same query, different subjects: private pages are owner-scoped.
    const aliceSearch = await (await fetch(`${base}/api/knowledge/search?q=audit`, {
      headers: { "x-test-user": "alice@example.com" },
    })).json();
    const bobSearch = await (await fetch(`${base}/api/knowledge/search?q=audit`, {
      headers: { "x-test-user": "bob@example.com" },
    })).json();
    assert.ok(!aliceSearch.hits.some((h) => h.id === "notes/bob-private"), "Alice must not see Bob's private page");
    assert.ok(!bobSearch.hits.some((h) => h.id === "notes/alice-private"), "Bob must not see Alice's private page");
  } finally {
    await close();
  }
});
