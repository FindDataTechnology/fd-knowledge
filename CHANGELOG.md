# Changelog

All notable changes to fd-knowledge will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.8] - 2026-12-19

### Fixed
- Compat contract now lives in the gate itself: an undeclared preset (`undefined` / `null` / blank) returns `null` (allow) instead of silently falling back to `agent-work` and blocking. Measured on prod 2026-12-19: `assertCreateAllowed(undefined,{type:"Whatever"})` returned `preset_forbidden`, the opposite of the documented "undeclared preset = no gate".
- `src/mcp/preset.js` no longer rewrites "undeclared" into `agent-work` (`?? "agent-work"` removed from all three helpers); the effective id is now explicit-arg > `FD_KNOWLEDGE_PROFILE` > undeclared.

### Added
- Red-then-green contract tests: undeclared never blocks (4 inputs), and a negative arm proving a *declared* preset still enforces its whitelist.

## [0.1.7] - 2026-12-19

### Added
- Preset-driven write gate (`src/core/knowledge-preset.js`, `src/mcp/preset.js`, `src/http/index.js`): an undeclared preset never blocks writes (compatibility contract); declares allowed types (OKF house types), public visibility, and feeds.

### Fixed
- Release workflow: multi-arch Docker build needs QEMU on amd64 runners (`exec format error` measured at v0.1.6).

## [0.1.2] - 2026-12-04

### Fixed
- Cold start no longer serves an empty index as "no matches": `startServer` / `createKnowledgeApp` / MCP `serveStdio` run an idempotent `ensureIndexReady()` that rebuilds only when the index is empty or behind the bundle.
- Search reports `knowledge_index_not_ready` (HTTP 503) instead of an empty hit list while the index is unbuilt.
- `/api/knowledge/health` now includes `indexedConcepts`, `bundledConcepts`, `indexReady`, `indexStale`.
- README now documents the actual read-only MCP tools and the current port/API exports.

- Deleting a page withdraws its public projection (anonymous read now 404s instead of serving the deleted body).
- Renaming a page withdraws the old id's projection.
- Editing a published page refreshes its public projection instead of leaving the old body public.
- An author can withdraw their own public projection; `platform` admins can still withdraw any page.

### Added
- Initial release of fd-knowledge (知库) — standalone knowledge base for AI agents
- OKF v0.3 format support (11 house types, trust/lifecycle/provenance)
- Pure core logic: OKF parsing, lint, search, map, attest, digest, bundle IO, publication
- Storage port interface with two implementations:
  - Host adapter (better-sqlite3, paas-compatible)
  - Zero-dep adapter (Node built-in SQLite + FTS5)
- REST API: concept CRUD, search, links, sharing, publication, index, metrics, digest, attestations
- MCP tools (read-only): list, get, search, map, health, metrics, public projections, digest status
- Human portal handlers: browse, supersede, review queue, feed management, evidence
- CLI: serve, lint, export, import, index, digest, rebuild-index, scheduler
- Bilingual landing page (EN / zh-CN) at `site/`
- Dockerfile for single-process container
- CI workflow (test, build, docker, release)

### Security
- No built-in authentication (expects gateway layer)
- Closed attestation registry (no arbitrary code execution)
- Allowlist-only DaaS connector
- Search telemetry capped at 10k rows, query text truncated

---

## Versioning

- **Major** — Breaking changes to OKF format, StoragePort interface, or REST/MCP contracts
- **Minor** — New features, new house types, new attestation runtimes, new API endpoints
- **Patch** — Bug fixes, documentation, CI, dependency updates

The package version in `package.json` is the source of truth for releases.