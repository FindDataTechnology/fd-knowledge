// Read-only MCP face. Knowledge is a read surface for agents: the tools here
// only search and read. Writes, verification, publishing and feed management
// stay on the REST/portal faces where identity is enforced.
//
// Transport: newline-delimited JSON-RPC 2.0 over stdio (the MCP stdio framing).

import readline from "node:readline";
import * as knowledge from "../core/knowledge-store.js";

const TOOLS = [
  {
    name: "search_knowledge",
    description:
      "Search knowledge concepts by free text. Returns ranked concept hits with id, title, " +
      "type, status, trust and a snippet. Follow up with read_page. Stale pages are excluded " +
      "by default and reported in an explicit excluded notice.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text query (terms are OR'd)." },
        limit: { type: "number", description: "Max hits (1-20, default 10)." },
        includeStale: { type: "boolean", description: "Include stale pages, marked stale (default false)." },
      },
      required: ["query"],
    },
  },
  {
    name: "read_page",
    description:
      "Read one knowledge concept (a wiki page) by id: frontmatter, trust metadata, " +
      "backlinks, and the full Markdown body.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Concept id, e.g. decisions/refund (from a search hit)." },
      },
      required: ["id"],
    },
  },
  {
    name: "search_feed",
    description:
      "Search knowledge concepts through a feed (read-only view with slice enforcement). " +
      "Requires a feedId; returns only concepts matching the feed's slice.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text query (terms are OR'd)." },
        feedId: { type: "string", description: "Feed id from feed creation." },
        limit: { type: "number", description: "Max hits (1-20, default 10)." },
      },
      required: ["query", "feedId"],
    },
  },
  {
    name: "read_feed_page",
    description:
      "Read one knowledge concept through a feed (read-only view with slice enforcement). " +
      "Deprecated concepts resolve to their replacement when it is in the slice.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Concept id, e.g. decisions/refund." },
        feedId: { type: "string", description: "Feed id from feed creation." },
      },
      required: ["id", "feedId"],
    },
  },
];

function text(text_) {
  return { content: [{ type: "text", text: text_ }] };
}

function errText(message) {
  return { content: [{ type: "text", text: `error: ${message}` }], isError: true };
}

function conceptLine(h) {
  return (
    `- ${JSON.stringify(h.title)} [id: ${h.id}] type=${h.type} status=${h.status} ` +
    `trust=${h.trust}${h.stale ? " stale" : ""}${h.supersededBy ? ` superseded_by=${h.supersededBy}` : ""}: ${h.snippet}`
  );
}

function callTool(name, args = {}) {
  switch (name) {
    case "search_knowledge": {
      const q = String(args.query || "").trim();
      if (!q) return errText("query is required");
      try {
        const { hits, excludedStale } = knowledge.searchConceptsWithDiagnostics(q, {
          limit: Math.max(1, Math.min(20, Number(args.limit) || 10)),
          includeStale: args.includeStale === true,
        });
        const lines = hits.length
          ? [`Hits (${hits.length}):`, ...hits.map(conceptLine)]
          : [`No matches for ${JSON.stringify(q)}.`];
        if (excludedStale.length) {
          lines.push(
            `Excluded ${excludedStale.length} stale page(s) — past stale_after, not current answers: ` +
            excludedStale.map((h) => h.id).join(", "),
          );
        }
        return text(lines.join("\n"));
      } catch (err) {
        // A not-ready index is not "no matches"; the caller must be able to tell.
        return errText(err.message);
      }
    }
    case "read_page": {
      const id = String(args.id || "").trim();
      if (!id) return errText("id is required");
      const concept = knowledge.getConcept(id);
      if (!concept) return errText(`concept ${JSON.stringify(id)} does not exist`);
      const backlinks = (concept.backlinks || []).map((b) => `${b.title || b.fromId} (${b.fromId})`);
      return text(
        [
          `Concept ${concept.id}`,
          `type=${concept.type} status=${concept.status} trust=${concept.trust}` +
            `${concept.stale ? " stale" : ""}${concept.supersededBy ? ` superseded_by=${concept.supersededBy}` : ""}`,
          `backlinks: ${backlinks.length ? backlinks.join(", ") : "none"}`,
          "",
          concept.body,
        ].join("\n"),
      );
    }
    case "search_feed": {
      const q = String(args.query || "").trim();
      const feedId = String(args.feedId || "").trim();
      if (!q) return errText("query is required");
      if (!feedId) return errText("feedId is required");
      try {
        const result = knowledge.searchConceptsWithFeed(q, {
          feedId,
          limit: Math.max(1, Math.min(20, Number(args.limit) || 10)),
        });
        if (result.rejected?.length) return errText(`Query exceeds feed slice: ${result.rejected.join(", ")}`);
        const lines = [
          `Feed: ${result.feed?.id} (slice: ${result.feed?.sliceHash})`,
          `Hits (${result.results.length}):`,
          ...result.results.map(conceptLine),
        ];
        return text(lines.join("\n"));
      } catch (err) {
        return errText(err.message);
      }
    }
    case "read_feed_page": {
      const id = String(args.id || "").trim();
      const feedId = String(args.feedId || "").trim();
      if (!id) return errText("id is required");
      if (!feedId) return errText("feedId is required");
      try {
        const result = knowledge.getConceptWithFeed(id, { feedId });
        if (!result?.concept) return errText(`concept ${JSON.stringify(id)} does not exist`);
        const concept = result.concept;
        return text(
          [
            `Feed: ${result.feed?.id} (slice: ${result.feed?.sliceHash})${result.replaced ? " [replaced deprecated]" : ""}`,
            `Concept ${concept.id}`,
            "",
            concept.body,
          ].join("\n"),
        );
      } catch (err) {
        return errText(err.message);
      }
    }
    default:
      return errText(`unknown tool ${JSON.stringify(name)}`);
  }
}

export function handleRpc(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fd-knowledge", version: "0.1.2" },
      },
    };
  }
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  if (method === "tools/call") {
    const result = callTool(params?.name, params?.arguments || {});
    return { jsonrpc: "2.0", id, result };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (id === undefined) return null; // notification
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
}

export function serveStdio() {
  knowledge.ensureIndexReady({ log: (line) => process.stderr.write(`${line}\n`) });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
      return;
    }
    const reply = handleRpc(msg);
    if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
  });
}
