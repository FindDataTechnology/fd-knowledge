// ── Knowledge storage ports ─────────────────────────────────────────────────
//
// The core never imports a database driver. Everything persistence-shaped goes
// through this port. Two drivers are provided, both yielding the identical port
// shape (proved by test/port-equivalence.test.js):
//
//   createNodeSqlitePort(dbPath)   — Node's built-in node:sqlite (zero native deps)
//   createBetterSqlitePort(dbPath) — better-sqlite3 (host/legacy deployments)
//
// Both are synchronous because the core's read/write paths are synchronous.

import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const PAGE_COLUMNS =
  "id, rel, type, title, description, status, trust, stale, generated_by, " +
  "generated_at, verified_by, verified_at, superseded_by, body, updated_at";

const SEARCH_LEDGER_CAP = 10000;

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function hashSlice(slice) {
  const str = JSON.stringify(slice);
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return `h${Math.abs(hash).toString(16)}`;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS knowledge_pages (
    id TEXT PRIMARY KEY, rel TEXT NOT NULL, type TEXT, title TEXT, description TEXT,
    status TEXT NOT NULL DEFAULT 'stable', trust TEXT NOT NULL DEFAULT 'unverified',
    stale INTEGER NOT NULL DEFAULT 0, generated_by TEXT, generated_at TEXT,
    verified_by TEXT, verified_at TEXT, superseded_by TEXT, body TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS knowledge_links (
    from_id TEXT NOT NULL, to_id TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (from_id, to_id)
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_links_to ON knowledge_links(to_id);
  CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(text, id UNINDEXED, title UNINDEXED);
  CREATE TABLE IF NOT EXISTS knowledge_digests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL,
    ok INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, summary_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_digests_ok ON knowledge_digests(ok, ran_at);
  CREATE TABLE IF NOT EXISTS knowledge_attestations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, concept_id TEXT NOT NULL, computation TEXT,
    digest TEXT, verdict TEXT NOT NULL, reason TEXT, computed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_attestations_concept
    ON knowledge_attestations(concept_id, computed_at DESC);
  CREATE TABLE IF NOT EXISTS knowledge_search_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL,
    concept_hits INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_search_events_at ON knowledge_search_events(at);
  CREATE TABLE IF NOT EXISTS knowledge_citations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, concept_id TEXT NOT NULL, at TEXT NOT NULL,
    via TEXT NOT NULL, ref TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_citations_concept ON knowledge_citations(concept_id);
  CREATE INDEX IF NOT EXISTS idx_knowledge_citations_at ON knowledge_citations(at);
  CREATE TABLE IF NOT EXISTS knowledge_feeds (
    id TEXT PRIMARY KEY, owner_scope TEXT NOT NULL, label TEXT NOT NULL,
    slice_json TEXT NOT NULL, created_at TEXT NOT NULL, disabled_at TEXT,
    expires_at TEXT, last_used_at TEXT, read_count INTEGER NOT NULL DEFAULT 0,
    slice_hash TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_feeds_owner ON knowledge_feeds(owner_scope);
`;

// One implementation, parameterized only by driver handle. Both drivers expose
// exec/prepare(...).run/get/all with positional parameters.
function createPort(handle, { pragma = true } = {}) {
  const db = handle;
  if (pragma) {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
  }
  db.exec(SCHEMA);

  let hasTrigram = false;
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts_v2 USING fts5(text, id UNINDEXED, title UNINDEXED, tokenize='trigram')");
    hasTrigram = true;
  } catch {
    // Old SQLite without the trigram tokenizer: lexical FTS + LIKE still work.
  }

  const q = (sql) => db.prepare(sql);
  const stmt = {
    insertPage: q(`INSERT OR REPLACE INTO knowledge_pages (${PAGE_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    insertFts: q("INSERT INTO knowledge_fts (text, id, title) VALUES (?, ?, ?)"),
    insertFtsV2: hasTrigram ? q("INSERT INTO knowledge_fts_v2 (text, id, title) VALUES (?, ?, ?)") : null,
    insertLink: q("INSERT OR REPLACE INTO knowledge_links (from_id, to_id, resolved) VALUES (?, ?, ?)"),
    // Single-concept index maintenance (2026-12-31). Used by reindexConcept()
    // so an ordinary write does not rebuild the whole bundle index.
    deletePageRow: q("DELETE FROM knowledge_pages WHERE id = ?"),
    deleteLinksFrom: q("DELETE FROM knowledge_links WHERE from_id = ?"),
    deleteFtsRow: q("DELETE FROM knowledge_fts WHERE id = ?"),
    deleteFtsV2Row: hasTrigram ? q("DELETE FROM knowledge_fts_v2 WHERE id = ?") : null,
    selectPageId: q("SELECT id FROM knowledge_pages WHERE id = ? LIMIT 1"),
    resolveLinksTo: q("UPDATE knowledge_links SET resolved = 1 WHERE to_id = ?"),
    unresolveLinksTo: q("UPDATE knowledge_links SET resolved = 0 WHERE to_id = ?"),
    selectPage: q(`SELECT ${PAGE_COLUMNS} FROM knowledge_pages WHERE id = ?`),
    selectAllPages: q(`SELECT ${PAGE_COLUMNS} FROM knowledge_pages ORDER BY id`),
    selectLinks: q("SELECT from_id AS fromId, to_id AS toId, resolved FROM knowledge_links ORDER BY from_id, to_id"),
    selectBacklinks: q(
      `SELECT l.from_id AS fromId, p.title AS title FROM knowledge_links l
       LEFT JOIN knowledge_pages p ON p.id = l.from_id WHERE l.to_id = ? ORDER BY l.from_id`,
    ),
    searchFts: q(
      `SELECT id, title, snippet(knowledge_fts, 0, '<mark>', '</mark>', ' … ', 24) AS snippet
       FROM knowledge_fts WHERE knowledge_fts MATCH ? ORDER BY bm25(knowledge_fts) LIMIT ?`,
    ),
    searchFtsV2: hasTrigram
      ? q(
          `SELECT id, title, snippet(knowledge_fts_v2, 0, '<mark>', '</mark>', ' … ', 24) AS snippet
           FROM knowledge_fts_v2 WHERE knowledge_fts_v2 MATCH ? ORDER BY bm25(knowledge_fts_v2) LIMIT ?`,
        )
      : null,
    likePages: q(
      "SELECT id, title, substr(body, 1, 220) AS snippet FROM knowledge_pages WHERE body LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' LIMIT ?",
    ),
    insertDigest: q("INSERT INTO knowledge_digests (ran_at, ok, delivered, summary_json) VALUES (?, ?, ?, ?)"),
    selectLastDigest: q(
      "SELECT ran_at AS ranAt, delivered, summary_json AS summaryJson FROM knowledge_digests WHERE ok = 1 ORDER BY ran_at DESC LIMIT 1",
    ),
    selectDigests: q("SELECT ran_at AS ranAt, ok, delivered, summary_json AS summaryJson FROM knowledge_digests ORDER BY ran_at DESC LIMIT ?"),
    insertAttestation: q(
      "INSERT INTO knowledge_attestations (concept_id, computation, digest, verdict, reason, computed_at) VALUES (?, ?, ?, ?, ?, ?)",
    ),
    selectLatestAttestation: q(
      "SELECT concept_id AS conceptId, computation, digest, verdict, reason, computed_at AS computedAt FROM knowledge_attestations WHERE concept_id = ? ORDER BY computed_at DESC, id DESC LIMIT 1",
    ),
    selectAttestations: q(
      "SELECT concept_id AS conceptId, computation, digest, verdict, reason, computed_at AS computedAt FROM knowledge_attestations WHERE concept_id = ? ORDER BY computed_at DESC, id DESC LIMIT ?",
    ),
    insertSearch: q("INSERT INTO knowledge_search_events (query, concept_hits, at) VALUES (?, ?, ?)"),
    pruneSearch: q(
      "DELETE FROM knowledge_search_events WHERE id < (SELECT id FROM knowledge_search_events ORDER BY id DESC LIMIT 1 OFFSET ?)",
    ),
    selectSearchStats: q(
      "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN concept_hits > 0 THEN 1 ELSE 0 END), 0) AS withConceptHits FROM knowledge_search_events",
    ),
    selectAttestationStats: q(
      `SELECT verdict, COUNT(*) AS n FROM knowledge_attestations a
       WHERE a.id = (SELECT MAX(b.id) FROM knowledge_attestations b WHERE b.concept_id = a.concept_id)
       GROUP BY verdict`,
    ),
    selectFailedAttestations: q("SELECT COUNT(*) AS n FROM knowledge_attestations WHERE verdict = 'failed'"),
    insertCitation: q("INSERT INTO knowledge_citations (concept_id, at, via, ref) VALUES (?, ?, ?, ?)"),
    insertFeed: q(
      "INSERT INTO knowledge_feeds (id, owner_scope, label, slice_json, created_at, expires_at, slice_hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ),
    selectFeed: q("SELECT * FROM knowledge_feeds WHERE id = ?"),
    selectFeeds: q("SELECT * FROM knowledge_feeds ORDER BY created_at DESC"),
    selectFeedsByOwner: q("SELECT * FROM knowledge_feeds WHERE owner_scope = ? ORDER BY created_at DESC"),
    deleteFeed: q("DELETE FROM knowledge_feeds WHERE id = ?"),
  };

  function insertPageRow(p, now) {
    stmt.insertPage.run(
      p.id,
      p.rel,
      p.type ?? null,
      p.title ?? null,
      p.description ?? null,
      p.status ?? "stable",
      p.trust ?? "unverified",
      p.stale ? 1 : 0,
      p.generatedBy ?? null,
      p.generatedAt ?? null,
      p.verifiedBy ?? null,
      p.verifiedAt ?? null,
      p.supersededBy ?? null,
      p.body ?? "",
      now,
    );
    const text = [p.title, p.description, p.body].filter(Boolean).join("\n");
    stmt.insertFts.run(text, p.id, p.title ?? "");
    if (stmt.insertFtsV2) stmt.insertFtsV2.run(text, p.id, p.title ?? "");
  }

  function feedRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      ownerScope: row.owner_scope,
      label: row.label,
      slice: JSON.parse(row.slice_json),
      createdAt: row.created_at,
      disabledAt: row.disabled_at,
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      readCount: row.read_count,
      sliceHash: row.slice_hash,
    };
  }

  function getFeed(id) {
    if (!id) return null;
    try {
      return feedRow(stmt.selectFeed.get(String(id)));
    } catch {
      return null;
    }
  }

  function createFeed({ id, ownerScope, label, slice, expiresAt } = {}) {
    if (!id || !ownerScope || !label || !slice) throw new Error("id, ownerScope, label, slice required");
    stmt.insertFeed.run(
      id,
      ownerScope,
      label,
      JSON.stringify(slice),
      new Date().toISOString(),
      expiresAt || null,
      hashSlice(slice),
    );
    return getFeed(id);
  }

  function updateFeed(id, patch) {
    const existing = getFeed(id);
    if (!existing) throw new Error("feed not found");
    const nextSlice = patch.slice ? { ...existing.slice, ...patch.slice } : existing.slice;
    const sets = ["label = ?", "slice_json = ?", "slice_hash = ?"];
    const params = [patch.label ?? existing.label, JSON.stringify(nextSlice), hashSlice(nextSlice)];
    if (patch.expiresAt !== undefined) {
      sets.push("expires_at = ?");
      params.push(patch.expiresAt);
    }
    if (patch.disabledAt !== undefined) {
      sets.push("disabled_at = ?");
      params.push(patch.disabledAt);
    }
    params.push(String(id));
    db.prepare(`UPDATE knowledge_feeds SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    return getFeed(id);
  }

  return {
    replaceKnowledgeIndex(pages = [], links = []) {
      const now = new Date().toISOString();
      db.exec("BEGIN");
      try {
        db.exec("DELETE FROM knowledge_pages");
        db.exec("DELETE FROM knowledge_links");
        db.exec("DELETE FROM knowledge_fts");
        if (hasTrigram) db.exec("DELETE FROM knowledge_fts_v2");
        for (const p of pages) insertPageRow(p, now);
        for (const l of links) stmt.insertLink.run(l.fromId, l.toId, l.resolved ? 1 : 0);
        db.exec("COMMIT");
        return pages.length;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    // Re-index ONE concept in place: replace its page row, its outbound links
    // and its FTS rows, then flip inbound links that point at it to resolved.
    // Same end state as replaceKnowledgeIndex for that page, at O(1) instead
    // of O(bundle) — writeConcept used to re-insert all 388 pages into both
    // FTS tables on every single write.
    upsertKnowledgeConcept(page, links = []) {
      if (!page?.id) return 0;
      const now = new Date().toISOString();
      db.exec("BEGIN");
      try {
        stmt.deletePageRow.run(page.id);
        stmt.deleteLinksFrom.run(page.id);
        stmt.deleteFtsRow.run(page.id);
        if (stmt.deleteFtsV2Row) stmt.deleteFtsV2Row.run(page.id);
        insertPageRow(page, now);
        for (const l of links) {
          const targetExists = l.toId === page.id || Boolean(stmt.selectPageId.get(l.toId));
          stmt.insertLink.run(l.fromId, l.toId, targetExists ? 1 : 0);
        }
        stmt.resolveLinksTo.run(page.id);
        db.exec("COMMIT");
        return 1;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    removeKnowledgeConcept(id) {
      if (!id) return 0;
      const key = String(id);
      db.exec("BEGIN");
      try {
        stmt.deletePageRow.run(key);
        stmt.deleteLinksFrom.run(key);
        stmt.deleteFtsRow.run(key);
        if (stmt.deleteFtsV2Row) stmt.deleteFtsV2Row.run(key);
        stmt.unresolveLinksTo.run(key);
        db.exec("COMMIT");
        return 1;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    upsertKnowledgePages(pages = []) {
      if (!pages.length) return 0;
      const now = new Date().toISOString();
      db.exec("BEGIN");
      try {
        for (const p of pages) insertPageRow(p, now);
        db.exec("COMMIT");
        return pages.length;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    upsertKnowledgeLinks(links = []) {
      if (!links.length) return 0;
      db.exec("BEGIN");
      try {
        for (const l of links) stmt.insertLink.run(l.fromId, l.toId, l.resolved ? 1 : 0);
        db.exec("COMMIT");
        return links.length;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    getKnowledgePageRow(id) {
      if (!id) return null;
      try {
        return stmt.selectPage.get(String(id)) ?? null;
      } catch {
        return null;
      }
    },

    listKnowledgePageRows() {
      try {
        return stmt.selectAllPages.all();
      } catch {
        return [];
      }
    },

    listKnowledgeLinks() {
      try {
        return stmt.selectLinks.all();
      } catch {
        return [];
      }
    },

    getKnowledgeBacklinks(id) {
      if (!id) return [];
      try {
        return stmt.selectBacklinks.all(String(id));
      } catch {
        return [];
      }
    },

    searchKnowledgeFts(matchExpr, { limit = 10 } = {}) {
      if (!matchExpr) return [];
      try {
        return stmt.searchFts.all(matchExpr, limit);
      } catch {
        return [];
      }
    },

    searchKnowledgeFtsTrigram(matchExpr, { limit = 10 } = {}) {
      if (!matchExpr || !stmt.searchFtsV2) return [];
      try {
        return stmt.searchFtsV2.all(matchExpr, limit);
      } catch {
        return [];
      }
    },

    likeKnowledgePages(likeExpr, { limit = 10 } = {}) {
      if (!likeExpr) return [];
      try {
        return stmt.likePages.all(likeExpr, likeExpr, limit);
      } catch {
        return [];
      }
    },

    recordKnowledgeDigest({ ranAt, ok, delivered = false, summary = null } = {}) {
      try {
        const info = stmt.insertDigest.run(
          String(ranAt),
          ok ? 1 : 0,
          delivered ? 1 : 0,
          summary ? JSON.stringify(summary) : null,
        );
        return Number(info.lastInsertRowid);
      } catch {
        return null;
      }
    },

    lastSuccessfulKnowledgeDigest() {
      try {
        return stmt.selectLastDigest.get() ?? null;
      } catch {
        return null;
      }
    },

    listKnowledgeDigests(limit = 10) {
      try {
        return stmt.selectDigests.all(limit);
      } catch {
        return [];
      }
    },

    recordKnowledgeAttestation({ conceptId, computation, digest, verdict, reason, computedAt } = {}) {
      if (!conceptId) return null;
      try {
        const info = stmt.insertAttestation.run(
          String(conceptId),
          computation ? String(computation) : null,
          digest ? String(digest) : null,
          String(verdict || "unknown"),
          reason ? String(reason) : null,
          String(computedAt || new Date().toISOString()),
        );
        return Number(info.lastInsertRowid);
      } catch {
        return null;
      }
    },

    latestKnowledgeAttestation(conceptId) {
      if (!conceptId) return null;
      try {
        return stmt.selectLatestAttestation.get(String(conceptId)) ?? null;
      } catch {
        return null;
      }
    },

    listKnowledgeAttestations(conceptId, limit = 20) {
      if (!conceptId) return [];
      try {
        return stmt.selectAttestations.all(String(conceptId), limit);
      } catch {
        return [];
      }
    },

    knowledgeSearchStats() {
      try {
        const row = stmt.selectSearchStats.get();
        const total = row?.total ?? 0;
        const withConceptHits = row?.withConceptHits ?? 0;
        return { total, withConceptHits, citationRate: total ? round4(withConceptHits / total) : null };
      } catch {
        return { total: 0, withConceptHits: 0, citationRate: null };
      }
    },

    knowledgeAttestationStats() {
      try {
        const latestByVerdict = Object.fromEntries(
          stmt.selectAttestationStats.all().map((r) => [r.verdict, r.n]),
        );
        return { latestByVerdict, failedRuns: stmt.selectFailedAttestations.get()?.n ?? 0 };
      } catch {
        return { latestByVerdict: {}, failedRuns: 0 };
      }
    },

    recordKnowledgeSearch({ query, conceptHits = 0, at } = {}) {
      try {
        const info = stmt.insertSearch.run(
          String(query || "").slice(0, 500),
          Math.max(0, Number(conceptHits) || 0),
          String(at || new Date().toISOString()),
        );
        stmt.pruneSearch.run(SEARCH_LEDGER_CAP);
        return Number(info.lastInsertRowid);
      } catch {
        return null;
      }
    },

    recordKnowledgeCitations(citations) {
      if (!Array.isArray(citations) || !citations.length) return 0;
      const now = new Date().toISOString();
      let count = 0;
      for (const c of citations) {
        if (!c?.concept_id) continue;
        // Parity with the platform ledger: only 'cite' is distinguished.
        const via = c.via === "cite" ? "cite" : "search";
        stmt.insertCitation.run(String(c.concept_id), String(c.at || now), via, c.ref ? String(c.ref).slice(0, 500) : null);
        count++;
      }
      return count;
    },

    listKnowledgeCitations({ conceptId, since, until, via, limit = 100 } = {}) {
      try {
        let sql = "SELECT id, concept_id AS conceptId, at, via, ref FROM knowledge_citations WHERE 1=1";
        const params = [];
        if (conceptId) { sql += " AND concept_id = ?"; params.push(String(conceptId)); }
        if (since) { sql += " AND at >= ?"; params.push(String(since)); }
        if (until) { sql += " AND at <= ?"; params.push(String(until)); }
        if (via) { sql += " AND via = ?"; params.push(String(via)); }
        sql += " ORDER BY at DESC LIMIT ?";
        params.push(limit);
        return db.prepare(sql).all(...params);
      } catch {
        return [];
      }
    },

    aggregateKnowledgeCitations({ since, until } = {}) {
      try {
        let sql = `SELECT concept_id AS conceptId,
          COUNT(*) AS hitCount,
          SUM(CASE WHEN via = 'cite' THEN 1 ELSE 0 END) AS citeCount,
          MAX(at) AS lastUsedAt,
          MAX(CASE WHEN via = 'search' THEN at END) AS lastSearchAt,
          MAX(CASE WHEN via = 'cite' THEN at END) AS lastCiteAt
          FROM knowledge_citations WHERE 1=1`;
        const params = [];
        if (since) { sql += " AND at >= ?"; params.push(String(since)); }
        if (until) { sql += " AND at <= ?"; params.push(String(until)); }
        sql += " GROUP BY concept_id ORDER BY hitCount DESC";
        return db.prepare(sql).all(...params);
      } catch {
        return [];
      }
    },

    citationDistributionReport({ since, until } = {}) {
      try {
        const agg = this.aggregateKnowledgeCitations({ since, until });
        const totalConcepts = db.prepare("SELECT COUNT(*) AS n FROM knowledge_pages").get()?.n ?? 0;
        const conceptsWithCitations = agg.length;
        const hitCounts = agg.map((r) => r.hitCount).sort((a, b) => a - b);
        const citeCounts = agg.map((r) => r.citeCount).sort((a, b) => a - b);
        const pct = (arr, p) => (arr.length ? arr[Math.floor((p / 100) * (arr.length - 1))] : 0);
        return {
          rows: agg,
          signals: {
            totalConcepts,
            conceptsWithCitations,
            coveragePct: totalConcepts ? round4(conceptsWithCitations / totalConcepts) : 0,
            hitCountP50: pct(hitCounts, 50),
            hitCountP90: pct(hitCounts, 90),
            citeCountP50: pct(citeCounts, 50),
            citeCountP90: pct(citeCounts, 90),
            zeroHitConcepts: totalConcepts - conceptsWithCitations,
            zeroCiteConcepts: agg.filter((r) => r.citeCount === 0).length,
          },
        };
      } catch {
        return { rows: [], signals: {} };
      }
    },

    createKnowledgeFeed: createFeed,
    getKnowledgeFeed: getFeed,

    listKnowledgeFeeds({ ownerScope } = {}) {
      try {
        return (ownerScope ? stmt.selectFeedsByOwner.all(String(ownerScope)) : stmt.selectFeeds.all()).map(feedRow);
      } catch {
        return [];
      }
    },

    updateKnowledgeFeed: updateFeed,

    rotateKnowledgeFeedKey(id) {
      const existing = getFeed(id);
      if (!existing) throw new Error("feed not found");
      db.prepare("UPDATE knowledge_feeds SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), String(id));
      const newFeed = createFeed({
        id: `${id}-${Date.now()}`,
        ownerScope: existing.ownerScope,
        label: `${existing.label} (rotated)`,
        slice: existing.slice,
        expiresAt: existing.expiresAt,
      });
      return { oldId: id, newFeed };
    },

    deleteKnowledgeFeed(id) {
      if (!id) return false;
      try {
        return stmt.deleteFeed.run(String(id)).changes > 0;
      } catch {
        return false;
      }
    },

    recordKnowledgeFeedRead(id) {
      if (!id) return null;
      try {
        db.prepare("UPDATE knowledge_feeds SET read_count = read_count + 1, last_used_at = ? WHERE id = ?").run(
          new Date().toISOString(),
          String(id),
        );
        return getFeed(id);
      } catch {
        return null;
      }
    },

    close() {
      db.close();
    },
  };
}

export function createNodeSqlitePort(dbPath) {
  const handle = new DatabaseSync(dbPath);
  // node:sqlite has no pragma() helper; exec is enough.
  return createPort(handle, { pragma: true });
}

export function createBetterSqlitePort(dbPath) {
  let Database;
  try {
    Database = createRequire(import.meta.url)("better-sqlite3");
  } catch (err) {
    throw new Error("better-sqlite3 is not installed; use createNodeSqlitePort or install the optional dependency", {
      cause: err,
    });
  }
  return createPort(new Database(dbPath), { pragma: true });
}
