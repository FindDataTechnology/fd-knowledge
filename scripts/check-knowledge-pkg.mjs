// Version alignment check (knowledge-product-extraction D2).
//
// Compares the runtime package version with the version the host pinned or the
// release manifest registered. A mismatch exits non-zero so CI/release stops
// instead of silently running an old knowledge package.
//
// Usage:
//   node scripts/check-knowledge-pkg.mjs [--expected X.Y.Z] [--paas /path/to/paas]
//                                        [--manifest version-manifest.json]

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    expected: { type: "string" },
    paas: { type: "string" },
    manifest: { type: "string", default: "version-manifest.json" },
  },
});

const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
const actual = pkg.version;
let expected = values.expected || null;
let source = "argument";

if (!expected && values.paas) {
  const host = JSON.parse(fs.readFileSync(path.resolve(values.paas, "package.json"), "utf8"));
  const deps = { ...host.dependencies, ...host.devDependencies };
  expected = deps[pkg.name] || null;
  source = `${values.paas}/package.json`;
}

if (!expected && fs.existsSync(values.manifest)) {
  const manifest = JSON.parse(fs.readFileSync(values.manifest, "utf8"));
  expected = manifest.knowledge || null;
  source = values.manifest;
}

if (!expected) {
  console.error("no expected version: pass --expected, --paas, or provide a manifest");
  process.exit(1);
}

if (expected !== actual) {
  console.error("VERSION MISMATCH");
  console.error(`  runtime package: ${actual}`);
  console.error(`  expected (${source}): ${expected}`);
  process.exit(1);
}

console.log(`version OK: ${actual} (${source})`);
