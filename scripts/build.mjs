// Build script for fd-knowledge
//
// Copies source files to dist/ with no transpilation (plain JS).
// Generates package.json for the dist folder.

import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve("src");
const DIST = path.resolve("dist");

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  // Clean dist
  if (fs.existsSync(DIST)) {
    fs.rmSync(DIST, { recursive: true });
  }

  // Copy source to dist
  copyDir(SRC, DIST);

  // Read package.json and create dist/package.json
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const distPkg = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    type: pkg.type,
    main: pkg.main,
    exports: pkg.exports,
    bin: pkg.bin,
    scripts: {
      serve: "node http/server.js",
      test: "node --test test/**/*.test.js",
    },
    keywords: pkg.keywords,
    author: pkg.author,
    license: pkg.license,
    engines: pkg.engines,
    dependencies: pkg.dependencies,
  };
  fs.writeFileSync(path.join(DIST, "package.json"), JSON.stringify(distPkg, null, 2));

  // Copy README, LICENSE
  for (const file of ["README.md", "LICENSE"]) {
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, path.join(DIST, file));
    }
  }

  console.log("Build complete: dist/ ready for publishing");
}

main();