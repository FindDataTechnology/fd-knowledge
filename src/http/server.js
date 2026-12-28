import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerKnowledgeRoutes } from "./index.js";
import { configureKnowledge, knowledgeDir, ensureIndexReady } from "../core/knowledge-store.js";
import { setPublicDir } from "../core/knowledge-publication.js";
import { createNodeSqlitePort } from "../ports/index.js";

const WORKBENCH_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "workbench");

// Build an Express app. The caller owns identity (humanActor/callerGroups) and
// the data root; this function only wires the knowledge surfaces.
export function createKnowledgeApp({ humanActor, callerGroups } = {}) {
  ensureIndexReady({ log: (line) => process.stderr.write(`${line}\n`) });
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  registerKnowledgeRoutes({ app, humanActor, callerGroups });

  // Human management workbench (static, no build step). APIs stay under /api/*.
  app.use(
    "/workbench",
    express.static(WORKBENCH_DIR, {
      index: "index.html",
      etag: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );
  app.get("/", (_req, res) => res.redirect(302, "/workbench/"));
  app.get("/favicon.ico", (_req, res) => res.redirect(302, "/workbench/favicon.svg"));
  return app;
}

export function startServer({
  port = Number(process.env.PORT) || 3030,
  host = process.env.KNOWLEDGE_HOST || undefined,
  dataDir,
  dbPath,
} = {}) {
  const root = path.resolve(dataDir || process.env.KNOWLEDGE_DATA_DIR || ".");
  const dir = path.join(root, "knowledge");
  configureKnowledge({
    knowledgeDir: dir,
    sharedDir: process.env.KNOWLEDGE_SHARED_DIR || null,
    defaultAudience: process.env.KNOWLEDGE_DEFAULT_AUDIENCE || null,
    storagePort: createNodeSqlitePort(path.resolve(dbPath || process.env.DB_PATH || path.join(root, "knowledge.db"))),
  });
  setPublicDir(process.env.KNOWLEDGE_PUBLIC_DIR || null);

  const app = createKnowledgeApp();
  const onListening = () => {
    process.stdout.write(`knowledge server listening on ${host || "0.0.0.0"}:${port} (bundle ${knowledgeDir()})\n`);
  };
  const server = host ? app.listen(port, host, onListening) : app.listen(port, onListening);
  return server;
}

// `node src/http/server.js` runs the standalone server directly.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  startServer();
}
