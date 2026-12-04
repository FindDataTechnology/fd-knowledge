#!/usr/bin/env node
// Worker: boots one fd-knowledge instance, reads JSON commands from stdin
// (newline-delimited), writes JSON responses to stdout.

import fs from "node:fs";
import path from "node:path";

const [port, dataDir] = process.argv.slice(2);

fs.mkdirSync(dataDir, { recursive: true });
const knowledgeDir = path.join(dataDir, "knowledge");
fs.mkdirSync(knowledgeDir, { recursive: true });

const { configureKnowledge } = await import("../src/core/knowledge-store.js");
const { setPublicDir } = await import("../src/core/knowledge-publication.js");
const { createNodeSqlitePort } = await import("../src/ports/index.js");
const { createKnowledgeApp } = await import("../src/http/server.js");
const { handleRpc } = await import("../src/mcp/index.js");

configureKnowledge({
  knowledgeDir,
  sharedDir: null,
  storagePort: createNodeSqlitePort(path.join(dataDir, "index.db")),
});
setPublicDir(null);

const app = createKnowledgeApp();
const server = app.listen(Number(port), () => {
  process.stdout.write("READY\n");
});

let buf = "";

process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  buf += chunk;
  const lines = buf.split("\n");
  buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const cmd = JSON.parse(line);
      if (cmd.mcp) {
        const reply = handleRpc(cmd.msg);
        process.stdout.write(JSON.stringify({ status: 200, body: reply }) + "\n");
      } else {
        const { method, urlPath, body, headers } = cmd;
        const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
          method,
          headers: { "content-type": "application/json", ...(headers || {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let json;
        try { json = JSON.parse(text); } catch { json = text; }
        process.stdout.write(JSON.stringify({ status: res.status, body: json }) + "\n");
      }
    } catch (err) {
      process.stdout.write(JSON.stringify({ status: 0, body: { error: err.message } }) + "\n");
    }
  }
});

// Keep alive until parent kills us
process.stdin.on("end", () => {});