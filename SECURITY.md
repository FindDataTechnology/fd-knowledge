# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 0.1.x   | ✅        |

Only the latest minor version receives security updates.

## Reporting a Vulnerability

**Do not open a public issue for security vulnerabilities.**

Email security findings to: **security@finddatatech.cloud**

Include:
- Description of the vulnerability
- Steps to reproduce
- Affected versions
- Potential impact
- Suggested fix (if any)

We aim to acknowledge within 48 hours and provide a fix timeline within 7 days.

## Security Model

### Threat Boundaries

fd-knowledge is designed as a **single-tenant, per-cell** knowledge base. Security assumptions:

| Boundary | Protection |
|----------|------------|
| **Bundle (Markdown files)** | File system permissions; owner-only write |
| **SQLite index** | Same process; no network exposure |
| **HTTP API** | No built-in auth; deploy behind gateway (e.g., wall-yizuo) |
| **MCP tools** | Read-only subset; no write/review/publish |
| **Public projection** | Explicit opt-in via `KNOWLEDGE_PUBLIC_DIR`; anonymous read-only |
| **Team sharing** | ACL by `audience` + `groups`; fail-closed for REST |

### No Built-in Authentication

fd-knowledge **does not implement authentication**. It expects:
- Identity resolution (`human:<id>`, groups) at the gateway/proxy layer
- `user` object passed via DI to HTTP/MCP handlers
- `knowledge-store` receives `groups` for ACL decisions

### Attestation Safety

- **Closed registry**: Pages cannot supply SQL, shell, URLs, or arbitrary JS
- **Allowlist-only DaaS**: Only operator-configured indicators (`KNOWLEDGE_DAAS_ALLOWLIST`)
- **Deterministic replay**: Attester re-runs and compares SHA-256 digest
- **No fallback**: Unconfigured runtime → `unavailable`, never page prose

### Data Handling

- No PII in core — concepts are user-authored knowledge
- Search telemetry (`knowledge_search_events`) stores query + hit count, capped at 10k rows
- Query text truncated to 500 chars; not exported via public/MCP
- Digest webhook (optional) sends formatted summary only

### Dependency Security

- Minimal deps: `better-sqlite3`, `js-yaml`, `node-schedule`, `express`
- `npm audit` runs in CI
- Pin exact versions in `package.json`
- `better-sqlite3` compiled from source in Docker (alpine + python3 + make + g++)

## Deployment Hardening

When deploying fd-knowledge:

1. **Run behind a gateway** (wall-yizuo, Caddy, nginx) with:
   - TLS termination
   - Auth (OIDC, API keys, mTLS)
   - Rate limiting
   - Request size limits

2. **Network isolation**:
   - No public internet access for the knowledge pod
   - DaaS connector (if used) egress only to configured `KNOWLEDGE_DAAS_URL`

3. **File system**:
   - `KNOWLEDGE_DIR` on persistent volume with `uid=1000`
   - `KNOWLEDGE_PUBLIC_DIR` (if used) separate volume, read-only for gateway

4. **Secrets**:
   - `KNOWLEDGE_DAAS_TOKEN` via Kubernetes secret / vault
   - Never in image, never in logs

## Known Limitations

- **No multi-tenancy in-process** — each cell/tenant needs its own process
- **No encryption at rest** — relies on volume encryption
- **No audit log** — only search telemetry (aggregated) and attestation ledger
- **CLI tokens** — `knowledge` CLI has no token minting; use gateway for API auth

## Security Updates

Security fixes released as patch versions. Subscribe to GitHub releases for notifications.