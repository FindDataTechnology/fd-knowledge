import express from "express";
import path from "node:path";
import { registerKnowledgeRoutes } from "./index.js";
import { configureKnowledge, knowledgeDir, ensureIndexReady } from "../core/knowledge-store.js";
import { setPublicDir } from "../core/knowledge-publication.js";
import { createNodeSqlitePort } from "../ports/index.js";

// Build an Express app. The caller owns identity (humanActor/callerGroups) and
// the data root; this function only wires the knowledge surfaces.
export function createKnowledgeApp({ humanActor, callerGroups } = {}) {
  ensureIndexReady({ log: (line) => process.stderr.write(`${line}\n`) });
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  registerKnowledgeRoutes({ app, humanActor, callerGroups });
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
