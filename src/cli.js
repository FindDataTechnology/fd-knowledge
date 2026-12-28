#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { configureKnowledge, knowledgeDir, createConcept, getConcept, searchConcepts, rebuildIndex } from "./core/knowledge-store.js";
import { lintBundle, formatReport } from "./core/knowledge-lint.js";
import { setPublicDir } from "./core/knowledge-publication.js";
import { createNodeSqlitePort } from "./ports/index.js";
import { startServer } from "./http/server.js";
import { serveStdio } from "./mcp/index.js";

const HELP = `knowledge — standalone knowledge base (知库)

Usage:
  knowledge serve [--port N] [--host HOST] [--data-dir DIR] [--db FILE]
  knowledge init [DIR]
  knowledge create --title TITLE [--type TYPE] [--id ID] [--body TEXT] [--space DIR]
  knowledge get ID
  knowledge search QUERY [--limit N]
  knowledge lint [DIR]
  knowledge mcp
  knowledge --help

Environment: KNOWLEDGE_DATA_DIR (default: cwd), DB_PATH, PORT, KNOWLEDGE_HOST.`;

function resolvePaths(values = {}) {
  const dataDir = path.resolve(values["data-dir"] || process.env.KNOWLEDGE_DATA_DIR || ".");
  const dir = values.dir || path.join(dataDir, "knowledge");
  const dbPath = values.db || process.env.DB_PATH || path.join(dataDir, "knowledge.db");
  configureKnowledge({ knowledgeDir: dir, storagePort: createNodeSqlitePort(dbPath) });
  setPublicDir(process.env.KNOWLEDGE_PUBLIC_DIR || null);
  return { dataDir, dir, dbPath };
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "--version" || command === "-v") {
    process.stdout.write(`${JSON.parse((await import("node:fs")).readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}\n`);
    return;
  }
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      port: { type: "string" },
      host: { type: "string" },
      "data-dir": { type: "string" },
      db: { type: "string" },
      id: { type: "string" },
      type: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      space: { type: "string" },
      limit: { type: "string" },
    },
  });

  if (command === "serve") {
    resolvePaths(values);
    startServer({
      port: Number(values.port) || undefined,
      host: values.host || undefined,
      dataDir: values["data-dir"],
      dbPath: values.db,
    });
    return;
  }
  if (command === "init") {
    const dir = path.resolve(positionals[0] || path.join(process.env.KNOWLEDGE_DATA_DIR || ".", "knowledge"));
    fs.mkdirSync(dir, { recursive: true });
    process.stdout.write(`initialized ${dir}\n`);
    return;
  }
  if (command === "lint") {
    const dir = path.resolve(positionals[0] || path.join(process.env.KNOWLEDGE_DATA_DIR || ".", "knowledge"));
    const result = lintBundle(dir);
    process.stdout.write(`${formatReport(result)}\n`);
    process.exitCode = result.errorCount > 0 ? 1 : 0;
    return;
  }
  if (command === "mcp") {
    resolvePaths(values);
    serveStdio();
    return;
  }

  // Data commands operate on the bundle + index.
  resolvePaths(values);
  if (command === "create") {
    if (!values.title) throw new Error("--title is required");
    const created = createConcept({
      id: values.id,
      type: values.type || "Note",
      title: values.title,
      body: values.body || "",
      by: "human:cli",
      space: values.space || "notes",
    });
    rebuildIndex();
    process.stdout.write(JSON.stringify(created, null, 2) + "\n");
    return;
  }
  if (command === "get") {
    const id = positionals[0];
    if (!id) throw new Error("usage: knowledge get ID");
    rebuildIndex();
    const page = getConcept(id);
    if (!page) {
      process.stderr.write(`not found: ${id}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(JSON.stringify(page, null, 2) + "\n");
    return;
  }
  if (command === "search") {
    const query = positionals.join(" ").trim();
    if (!query) throw new Error("usage: knowledge search QUERY");
    rebuildIndex();
    const hits = searchConcepts(query, { limit: Math.max(1, Math.min(20, Number(values.limit) || 10)) });
    process.stdout.write(JSON.stringify({ query, hits }, null, 2) + "\n");
    return;
  }
  throw new Error(`unknown command: ${command}\n${HELP}`);
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

export { main, knowledgeDir };
