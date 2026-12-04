import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(__dirname, "..", "scripts", "shape-parity-worker.mjs");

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
          resolve({ child, port, send: (cmd) => sendCmd(child, cmd) });
        }
      }
    });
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

test("shape parity: two instances produce identical REST + MCP responses", async () => {
  const portA = 7301, portB = 7302;
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-parity-a-"));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-parity-b-"));
  const A = await startInstance(portA, dirA);
  const B = await startInstance(portB, dirB);

  try {
    let mismatches = 0, checks = 0;
    function check(name, a, b) {
      checks++;
      const na = normalize(a), nb = normalize(b);
      if (JSON.stringify(na) !== JSON.stringify(nb)) {
        mismatches++;
        console.error(`  MISMATCH: ${name}\n    A: ${JSON.stringify(na)}\n    B: ${JSON.stringify(nb)}`);
      }
    }
    async function req(inst, method, urlPath, body) {
      return inst.send({ method, urlPath, body });
    }
    async function mcp(inst, msg) {
      return inst.send({ mcp: true, msg });
    }

    // REST
    check("GET /types", await req(A, "GET", "/api/knowledge/types"), await req(B, "GET", "/api/knowledge/types"));

    const pageData = {
      id: "notes/parity-test",
      type: "Reference",
      title: "Parity Test Page",
      body: "refunds within thirty days and contract clause details",
    };
    let pageA;
    {
      const a = await req(A, "POST", "/api/knowledge/pages", pageData);
      const b = await req(B, "POST", "/api/knowledge/pages", pageData);
      check("POST /pages (explicit id)", a, b);
      pageA = a.body?.page;
    }

    {
      const autoData = { type: "Note", title: "Auto-ID Page", body: "auto" };
      check("POST /pages (auto-id)", await req(A, "POST", "/api/knowledge/pages", autoData), await req(B, "POST", "/api/knowledge/pages", autoData));
    }

    check("GET /pages (list)", await req(A, "GET", "/api/knowledge/pages"), await req(B, "GET", "/api/knowledge/pages"));

    const id = pageA?.id || "notes/parity-test";
    check("GET /pages/:id (read)", await req(A, "GET", `/api/knowledge/pages/${id}`), await req(B, "GET", `/api/knowledge/pages/${id}`));
    check("GET /pages/:id (404)", await req(A, "GET", "/api/knowledge/pages/nonexistent-page"), await req(B, "GET", "/api/knowledge/pages/nonexistent-page"));

    check("GET /search?q=refund", await req(A, "GET", "/api/knowledge/search?q=refund"), await req(B, "GET", "/api/knowledge/search?q=refund"));
    check("GET /search?q=contract", await req(A, "GET", "/api/knowledge/search?q=contract"), await req(B, "GET", "/api/knowledge/search?q=contract"));
    check("GET /search?q=nonexistent", await req(A, "GET", "/api/knowledge/search?q=nonexistent-term-xyz"), await req(B, "GET", "/api/knowledge/search?q=nonexistent-term-xyz"));

    check("GET /health", await req(A, "GET", "/api/knowledge/health"), await req(B, "GET", "/api/knowledge/health"));
    check("GET /metrics", await req(A, "GET", "/api/knowledge/metrics"), await req(B, "GET", "/api/knowledge/metrics"));
    check("GET /graph", await req(A, "GET", "/api/knowledge/graph"), await req(B, "GET", "/api/knowledge/graph"));

    check("PUT /pages/:id (update)", await req(A, "PUT", `/api/knowledge/pages/${id}`, { title: "Updated Title", body: "Updated body text" }), await req(B, "PUT", `/api/knowledge/pages/${id}`, { title: "Updated Title", body: "Updated body text" }));
    check("POST /pages/:id/verify", await req(A, "POST", `/api/knowledge/pages/${id}/verify`, {}), await req(B, "POST", `/api/knowledge/pages/${id}/verify`, {}));
    check("POST /pages/:id/links", await req(A, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test" }), await req(B, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test" }));
    check("POST /pages/:id/links (remove)", await req(A, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test", remove: true }), await req(B, "POST", `/api/knowledge/pages/${id}/links`, { to: "notes/parity-test", remove: true }));

    // MCP
    check("MCP tools/list", await mcp(A, { jsonrpc: "2.0", id: 1, method: "tools/list" }), await mcp(B, { jsonrpc: "2.0", id: 1, method: "tools/list" }));
    check("MCP search_knowledge(refund)", await mcp(A, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "refund" } } }), await mcp(B, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "refund" } } }));
    check("MCP search_knowledge(contract)", await mcp(A, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "contract" } } }), await mcp(B, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "contract" } } }));
    check("MCP search_knowledge(nonexistent)", await mcp(A, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "nonexistent-xyz" } } }), await mcp(B, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_knowledge", arguments: { query: "nonexistent-xyz" } } }));
    check("MCP read_page", await mcp(A, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_page", arguments: { id } } }), await mcp(B, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_page", arguments: { id } } }));
    check("MCP read_page (not found)", await mcp(A, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read_page", arguments: { id: "nonexistent-page" } } }), await mcp(B, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read_page", arguments: { id: "nonexistent-page" } } }));
    check("MCP initialize", await mcp(A, { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2024-11-05" } }), await mcp(B, { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2024-11-05" } }));

    assert.equal(mismatches, 0, `${mismatches}/${checks} shape parity checks mismatched`);
  } finally {
    A.child.kill();
    B.child.kill();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});