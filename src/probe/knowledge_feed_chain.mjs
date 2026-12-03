#!/usr/bin/env node
// Knowledge feed chain probe (promote-knowledge-to-product 9.1).
//
// Chain: create entry -> hit inside the entry -> invisible outside the slice ->
// widened request refused -> unreviewed invisible (default min_trust) ->
// disabled gives a clear error -> rotated old key fails, new key works ->
// HTTP and MCP visible sets agree.
//
// Four exit codes (chain-electrification):
//   0 ok               every arm fired and agreed
//   1 violation        an arm disagreed with the spec
//   2 cannot-judge     bundle/DB unreadable, or a prerequisite is absent so an
//                      arm could not fire (e.g. no unreviewed concept exists)
//   3 not-electrified  the entry's key model is absent from this build, so the
//                      "key" arms cannot be exercised at all
//
// Evidence is taken from the product's own native returns (the store's
// functions and the MCP face), never re-derived here.
//
// Usage (in-process, temp bundle; needs the package's own deps):
//   node src/probe/knowledge_feed_chain.mjs
import { mkdtempSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const STATES = { OK: 0, VIOLATION: 1, CANNOT_JUDGE: 2, NOT_ELECTRIFIED: 3 };

export function classify(ev) {
  if (ev.db !== "ok") return [STATES.CANNOT_JUDGE, `cannot-judge: ${ev.dbError || "store unreadable"}`];
  // A violation outranks EVERY softer state: if an arm that did fire disagreed,
  // that red must never be masked by "not-electrified" or "an arm did not fire".
  // (Caught by this probe's own negative control: breaking arm 3 while the key
  // model was absent still reported exit 3 — the softer state hid the red.)
  if (ev.violations?.length) return [STATES.VIOLATION, `violation: ${ev.violations.join("; ")}`];
  if (ev.feedKeyModelAbsent) {
    return [
      STATES.NOT_ELECTRIFIED,
      "not-electrified: the feed key model is absent (feeds carry no minted key and no key-auth face), " +
        "so 'key rotation' / 'HTTP-vs-MCP visible set' arms cannot fire",
    ];
  }
  if (ev.armsMissing?.length) return [STATES.CANNOT_JUDGE, `cannot-judge: arms did not fire: ${ev.armsMissing.join(", ")}`];
  return [STATES.OK, `ok: ${ev.fired} arms fired and agreed`];
}

async function run() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "knowledge-feed-probe-"));
  mkdirSync(path.join(tmp, "knowledge"), { recursive: true });
  process.env.PLATFORM_DATA_DIR = tmp;
  process.env.DB_PATH = path.join(tmp, "app.db");
  process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

  const ev = { db: "ok", violations: [], armsMissing: [], fired: 0 };

  let knowledge, mcp;
  try {
    knowledge = await import("../core/knowledge-store.js");
    mcp = await import("../mcp/index.js");
    const { createNodeSqlitePort } = await import("../ports/index.js");
    const { configureKnowledge } = knowledge;
    configureKnowledge({
      knowledgeDir: path.join(tmp, "knowledge"),
      sharedDir: null,
      defaultAudience: null,
      storagePort: createNodeSqlitePort(path.join(tmp, "probe.db")),
    });
  } catch (err) {
    ev.db = "bad";
    ev.dbError = `${err?.code||""} ${err?.message||""}`.trim() || JSON.stringify(err);
    ev.stack = (err?.stack||"").split("\n").slice(0,4).join(" | ");
    return ev;
  }

  try {
    // Fixture: one reviewed (passes the default slice), one unreviewed, one
    // deprecated pointing at the reviewed page.
    knowledge.createConcept({ id: "notes/reviewed", type: "Note", title: "Reviewed note", body: "alpha content" });
    knowledge.verifyConcept("notes/reviewed", "human:probe");
    knowledge.createConcept({ id: "notes/unreviewed", type: "Note", title: "Unreviewed note", body: "alpha unreviewed" });
    knowledge.createConcept({ id: "notes/old", type: "Note", title: "Old note", body: "alpha old" });
    // Review first (in-slice), THEN set status/superseded: createConcept ignores
    // those two keys, and verifyConcept rewrites frontmatter from the current
    // copy — so the order matters or the deprecation is silently dropped.
    knowledge.verifyConcept("notes/old", "human:probe");
    knowledge.updateConceptFrontmatter("notes/old", { status: "deprecated", superseded_by: "/notes/reviewed.md" });
    knowledge.rebuildIndex();

    // 1. create entry (default min_trust = human-reviewed).
    const feed = knowledge.createFeed({
      id: "probe-feed",
      ownerScope: "probe@local",
      label: "Probe feed",
      slice: {},
    });
    ev.fired += 1;

    // 2. hit inside the entry (a term only the reviewed concept carries).
    const inside = knowledge.searchConceptsWithFeed("reviewed", { feedId: feed.id });
    if (!inside.results.some((r) => r.id === "notes/reviewed")) {
      ev.violations.push("arm 2: a reviewed concept is not visible through the entry");
    } else {
      ev.fired += 1;
    }

    // 3. an unreviewed match is not silently dropped OR silently returned: the
    // store REFUSES a request whose matches cross the slice (SLICE_VIOLATION).
    // That refusal is the mechanism the spec asks for ("放宽被指名拒绝").
    try {
      const widened = knowledge.searchConceptsWithFeed("unreviewed", { feedId: feed.id });
      if (widened.results.some((r) => r.id === "notes/unreviewed")) {
        ev.violations.push("arm 3: an unreviewed concept was returned under the default min_trust");
      } else {
        ev.violations.push("arm 3: an unreviewed match was dropped silently instead of refused");
      }
    } catch (err) {
      if (err?.code === "SLICE_VIOLATION") ev.fired += 1;
      else ev.violations.push(`arm 3: unreviewed match threw ${err?.code ?? err} (want SLICE_VIOLATION)`);
    }

    // 4. deprecated resolves to its replacement (not shown as current).
    const dep = knowledge.getConceptWithFeed("notes/old", { feedId: feed.id });
    if (dep?.replaced && dep.concept?.id === "notes/reviewed") {
      ev.fired += 1;
    } else {
      ev.violations.push("arm 4: a deprecated concept did not resolve to its replacement");
    }

    // 5. disabled gives a clear, distinct error.
    knowledge.disableFeed(feed.id);
    try {
      knowledge.searchConceptsWithFeed("alpha", { feedId: feed.id });
      ev.violations.push("arm 5: a disabled entry returned results instead of an error");
    } catch (err) {
      if (err?.code === "FEED_DISABLED") ev.fired += 1;
      else ev.violations.push(`arm 5: disabled entry threw ${err?.code ?? err?.message ?? err} (want FEED_DISABLED)`);
    }
    knowledge.enableFeed(feed.id);

    // 6. MCP face agrees with the store's visible set for the same query.
    const rpc = mcp.handleRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search_feed", arguments: { query: "reviewed", feedId: feed.id } },
    });
    const mcpText = rpc?.result?.content?.[0]?.text ?? "";
    const storeIds = new Set(inside.results.map((r) => r.id));
    const mcpMentionsReviewed = mcpText.includes("notes/reviewed");
    const mcpMentionsUnreviewed = mcpText.includes("notes/unreviewed");
    if (storeIds.has("notes/reviewed") === mcpMentionsReviewed && mcpMentionsUnreviewed === false) {
      ev.fired += 1;
    } else {
      ev.violations.push("arm 6: MCP face and store disagree on the visible set");
    }

    // Arms 7/8 (key rotation, HTTP-vs-MCP via a key) require the feed key
    // model: a feed that carries a minted key, and a key-auth HTTP face. Neither
    // exists in this build, so those arms cannot fire — that is exit 3, not a
    // pass and not a fail.
    const hasKey = Boolean(feed.key);
    ev.feedKeyModelAbsent = !hasKey;
  } catch (err) {
    ev.db = "bad";
    ev.dbError = `${err?.code||""} ${err?.message||""}`.trim() || JSON.stringify(err);
    ev.stack = (err?.stack||"").split("\n").slice(0,4).join(" | ");
  }
  return ev;
}

async function main() {
  const ev = await run();
  const [code, verdict] = classify(ev);
  process.stderr.write(`knowledge-feed-chain verdict=${verdict}\n`);
  process.exit(code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
