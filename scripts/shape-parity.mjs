#!/usr/bin/env node
// Shape parity: boot two fd-knowledge instances in separate processes,
// run identical REST + MCP ops, compare field-by-field.
// Volatile fields (generated.at timestamps) are normalized.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WORKER = path.resolve(import.meta.dirname, "shape-parity-worker.mjs");

function startInstance(port, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, String(port), dataDir], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    let ready = false;
    child.stdout.setEncoding("utf8");
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        if (line.startsWith("READY")) {
          ready = true;
          resolve({ child, port, dataDir, send: (cmd) => sendCmd(child, cmd) });
        }
      }
    });
    child.stderr.on("data", (d) => process.stderr.write(`[worker:${port}] ${d}`));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!ready) reject(new Error(`Worker exited before READY: code ${code}`));
    });
  });
}

function sendCmd(child, cmd) {
  return new Promise((resolve, reject) => {
    const handler = (data) => {
      const text = data.toString();
      const lines = text.split("\n");
      for (const line of lines) {
        if (line.startsWith("{") && line.includes('"status"')) {
          child.stdout.removeListener("data", handler);
          resolve(JSON.parse(line));
        }
      }
    };
    child.stdout.on("data", handler);
    child.stdin.write(JSON.stringify(cmd) + "\n");
  });
}

function normalize(obj) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(normalize);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "generated" && v && typeof v === "object") {
      out[k] = { by: v.by };
    } else if (k === "generatedAt" || k === "verifiedAt" || k === "fetchedAt" || k === "updatedAt" || k === "createdAt" || k === "at") {
      continue;
    } else {
      out[k] = normalize(v);
    }
  }
  return out;
}

function deepEqual(a, b, p = "") {
  if (a === b) return true;
  if (typeof a !== typeof b) {
    console.log(`  MISMATCH at ${p}: type ${typeof a} vs ${typeof b}`);
    return false;
  }
  if (a === null || b === null) {
    if (a === b) return true;
    console.log(`  MISMATCH at ${p}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    return false;
  }
  if (typeof a !== "object") {
    if (a !== b) { console.log(`  MISMATCH at ${p}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`); return false; }
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    console.log(`  MISMATCH at ${p}: array vs non-array`);
    return false;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) { console.log(`  MISMATCH at ${p}: length ${a.length} vs ${b.length}`); return false; }
    for (let i = 0; i < a.length; i++) { if (!deepEqual(a[i], b[i], `${p}[${i}]`)) return false; }
    return true;
  }
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.length !== kb.length) { console.log(`  MISMATCH at ${p}: key count ${ka.length} vs ${kb.length}`); return false; }
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) { console.log(`  MISMATCH at ${p}: key ${ka[i]} vs ${kb[i]}`); return false; }
    if (!deepEqual(a[ka[i]], b[ka[i]], `${p}.${ka[i]}`)) return false;
  }
  return true;
}

async function main() {
  const portA = 7301, portB = 7302;
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-parity-a-"));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-parity-b-"));

  console.log("=== fd-knowledge shape parity: two instances ===\n");
  const A = await startInstance(portA, dirA);
  const B = await startInstance(portB, dirB);
  console.log(`Instance A: :${portA}`);
  console.log(`Instance B: :${portB}`);

  let mismatches = 0, checks = 0;
  function check(name, a, b) {
    checks++;
    const na = normalize(a), nb = normalize(b);
    if (deepEqual(na, nb)) {
      console.log(`  ✓ ${name}`);
    } else {
      console.log(`  ✗ ${name}`);
      mismatches++;
    }
  }

  async function req(inst, method, urlPath, body) {
    return inst.send({ method, urlPath, body });
  }

  async function mcp(inst, msg) {
    return inst.send({ mcp: true, msg });
  }

  // REST: GET /api/knowledge/types
  check("GET /types", await req(A, "GET", "/api/knowledge/types"), await req(B, "GET", "/api/knowledge/types"));

  // REST: POST /api/knowledge/pages (explicit id)
  const pageData = {
    id: "notes/parity-test",
    type: "Reference",
    title: "Parity Test Page",
    description: "A page for shape parity testing",
    body: "This is the body of the parity test page. It contains refunds within thirty days and also some contract clause details.",
  };
  let pageA;
  {
    const a = await req(A, "POST", "/api/knowledge/pages", pageData);
    const b = await req(B, "POST", "/api/knowledge/pages", pageData);
    check("POST /pages (explicit id)", a, b);
    pageA = a.body?.page;
  }

  // REST: POST /api/knowledge/pages (auto-id)
  {
    const autoData = { type: "Note", title: "Auto-ID Page", body: "Created without explicit id" };
    check("POST /pages (auto-id)", await req(A, "POST", "/api/knowledge/pages", autoData), await req(B, "POST", "/api/knowledge/pages", autoData));
  }

  // REST: GET /api/knowledge/pages (list)
  check("GET /pages (list)", await req(A, "GET", "/api/knowledge/pages"), await req(B, "GET", "/api/knowledge/pages"));

  // REST: GET /api/knowledge/pages/:id (read)
  {
    const id = pageA?.id || "notes/parity-test";
    check("GET /pages/:id (read)", await req(A, "GET", `/api/knowledge/pages/${id}`), await req(B, "GET", `/api/knowledge/pages/${id}`));
  }

  // REST: GET /api/knowledge/pages/:id (not found)
  check("GET /pages/:id (404)", await req(A, "GET", "/api/knowledge/pages/nonexistent-page"), await req(B, "GET", "/api/knowledge/pages/nonexistent-page"));

  // REST: GET /api/knowledge/search
  check("GET /search?q=refund", await req(A, "GET", "/api/knowledge/search?q=refund"), await req(B, "GET", "/api/knowledge/search?q=refund"));
  check("GET /search?q=contract", await req(A, "GET", "/api/knowledge/search?q=contract"), await req(B, "GET", "/api/knowledge/search?q=contract"));
  check("GET /search?q=nonexistent", await req(A, "GET", "/api/knowledge/search?q=nonexistent-term-xyz"), await req(B, "GET", "/api/knowledge/search?q=nonexistent-term-xyz"));

  // REST: GET /api/knowledge/health
  check("GET /health", await req(A, "GET", "/api/knowledge/health"), await req(B, "GET", "/api/knowledge/health"));

  // REST: GET /api/knowledge/metrics
  check("GET /metrics", await req(A, "GET", "/api/knowledge/metrics"), await req(B, "GET", "/api/knowledge/metrics"));

  // REST: GET /api/knowledge/graph
  check("GET /graph", await req(A, "GET", "/api/knowledge/graph"), await req(B, "GET", "/api/knowledge/graph"));

  // REST: PUT /api/knowledge/pages/:id (update)
  {
    const id = pageA?.id || "notes/parity-test";
    check("PUT /pages/:id (update)", await req(A, "PUT", `/api/knowledge/pages/${id}`, { title: "Updated Title", body: "Updated body text" }), await req(B, "PUT", `/api/knowledge/pages/${id}`, { title: "Updated Title", body: "Updated body text" }));
  }

  // REST: POST /api/knowledge/pages/:id/verify
  {
    const id = pageA?.id || "notes/parity-test";
    check("POST /pages/:id/verify", await req(A, "POST", `/api/knowledge/pages/${id}/verify`, {}), await req(B, "POST", `/api/knowledge/pages/${id}/verify`, {}));
  }

  // REST: POST /api/knowledge/pages/:id/links
  {
    const id = pageA?.id || "notes/parity-test";
    check("POST /pages/:id/links", await req(A, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test" }), await req(B, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test" }));
  }

  // REST: POST /api/knowledge/pages/:id/links (remove)
  {
    const id = pageA?.id || "notes/parity-test";
    check("POST /pages/:id/links (remove)", await req(A, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test", remove: true }), await req(B, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test", remove: true }));
  }

  // ── MCP: tools/list ────────────────────────────────────────────────
  check("MCP tools/list", await mcp(A, { jsonrpc: "2.0", id: 1, method: "tools/list" }), await mcp(B, { jsonrpc: "2.0", id: 1, method: "tools/list" }));

  // ── MCP: search_knowledge ──────────────────────────────────────────
  check("MCP search_knowledge(refund)", await mcp(A, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "refund" } } }), await mcp(B, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "refund" } } }));
  check("MCP search_knowledge(contract)", await mcp(A, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "contract" } } }), await mcp(B, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "contract" } } }));
  check("MCP search_knowledge(nonexistent)", await mcp(A, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "nonexistent-xyz" } } }), await mcp(B, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "nonexistent-xyz" } } }));

  // ── MCP: read_page ─────────────────────────────────────────────────
  {
    const id = pageA?.id || "notes/parity-test";
    check("MCP read_page", await mcp(A, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_page", arguments: { id } } }), await mcp(B, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_page", arguments: { id } } }));
  }

  // ── MCP: read_page (not found) ─────────────────────────────────────
  check("MCP read_page (not found)", await mcp(A, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read_page", arguments: { id: "nonexistent-page" } } }), await mcp(B, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read_page", arguments: { id: "nonexistent-page" } } }));

  // ── MCP: initialize ────────────────────────────────────────────────
  check("MCP initialize", await mcp(A, { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2024-11-05" } }), await mcp(B, { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2024-11-05" } }));

  // ── Cleanup ────────────────────────────────────────────────────────
  A.child.kill();
  B.child.kill();
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });

  console.log(`\n=== Results: ${checks - mismatches}/${checks} checks passed, ${mismatches} mismatches ===`);
  process.exit(mismatches > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Parity script failed:", err);
  process.exit(1);
});