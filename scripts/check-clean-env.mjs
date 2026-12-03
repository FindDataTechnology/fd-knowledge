// Clean-environment check: pack the package, install the tarball in a temp
// project, and prove `npx knowledge serve` starts and answers REST.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "fdk-clean-"));
const tarball = execFileSync("npm", ["pack", "--silent", "--pack-destination", work], {
  cwd: root,
  encoding: "utf8",
}).trim().split("\n").pop().trim();

execFileSync("npm", ["init", "-y"], { cwd: work, stdio: "ignore" });
execFileSync("npm", ["install", "--no-audit", "--no-fund", path.join(work, tarball)], {
  cwd: work,
  stdio: "ignore",
});

const port = 39000 + Math.floor(Math.random() * 500);
const child = spawn(path.join(work, "node_modules/.bin/knowledge"), ["serve", "--port", String(port)], {
  cwd: work,
  env: { ...process.env, KNOWLEDGE_DATA_DIR: work },
  stdio: "ignore",
});
try {
  let res;
  for (let i = 0; i < 40; i++) {
    try {
      res = await fetch(`http://127.0.0.1:${port}/api/knowledge/health`);
      if (res.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!res?.ok) throw new Error("clean-env server did not answer /api/knowledge/health");
  const health = await res.json();
  if (typeof health.errorCount !== "number") throw new Error("unexpected health shape");
  console.log(`clean-env OK: ${tarball}, npx knowledge serve answered on :${port}`);
} finally {
  child.kill();
  fs.rmSync(work, { recursive: true, force: true });
}
