# Changelog

All notable changes to fd-knowledge will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-04

### Fixed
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