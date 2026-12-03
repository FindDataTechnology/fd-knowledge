# Contributing to fd-knowledge

Thank you for your interest in contributing to 知库 (Zhiku)!

## Code of Conduct

This project follows the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/). By participating, you agree to uphold this code.

## How to Contribute

### Reporting Bugs

- Check existing issues first
- Use the bug report template
- Include: Node version, OS, steps to reproduce, expected vs actual behavior

### Suggesting Features

- Open a feature request issue
- Explain the use case and why it belongs in core vs. a plugin
- Reference relevant specs (OKF, OpenSpec) if applicable

### Pull Requests

1. Fork the repo
2. Create a feature branch: `git checkout -b feat/your-feature`
3. Make changes with tests
4. Run `npm test && npm run lint && npm run check:clean`
5. Submit PR against `main`

## Development Setup

```bash
# Clone
git clone https://github.com/FindDataTechnology/fd-knowledge
cd fd-knowledge

# Install (Node ≥ 22)
npm ci

# Build
npm test

# Test
npm test

# Lint
npx biome check .
```

## Architecture Guidelines

### Core Principles

1. **Pure logic in core** — No DB imports, no env reads for data location, no side effects
2. **Storage via ports** — All persistence through `KnowledgeStoragePort` interface
3. **OKF v0.3 compliance** — Frontmatter semantics are the contract
4. **Degrade-open** — Missing config = feature disabled, not crash
5. **Deterministic** — Same input → same output; no LLM in core paths

### Adding New Core Features

1. Add pure functions to `src/core/`
2. Export from `src/core/index.ts`
3. Wire into `knowledge-store.ts` if it needs storage
4. Add HTTP handler in `src/http/index.ts` if REST needed
5. Add MCP tool in `src/mcp/index.ts` if read-only
6. Add tests

### Storage Port Changes

The `KnowledgeStoragePort` interface is the contract between core and storage. Changes require:
1. Update interface in `src/ports/index.ts`
2. Update both implementations (`host-adapter.ts`, `zero-dep-adapter.ts`)
3. Add port equivalence test (same input → same output)

## Testing

- Unit tests in `test/**/*.test.js`
- Run with `npm test` (Node native test runner)
- Port equivalence tests must pass for any storage change

## Style

- Plain JavaScript ES modules; the core imports no database driver
- Biome for formatting/linting (`npx biome check .`)
- Conventional Commits for messages

## Release Process

1. Version bump in `package.json`
2. Tag: `git tag v<version> && git push origin v<version>`
3. CI publishes to npm and Docker registry
4. GitHub Release created automatically

## Questions?

Open a discussion or issue — we're happy to help!