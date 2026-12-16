# knowledge-freshness-review — 过期知识点名与复核闭环

（蓝图故事：paas-tide/product-blueprints/zhiku-knowledge.yaml `us-zk-freshness`）

## Why（2026-12-17 对真身复核后的精确差距）

已有：`stale_after` frontmatter、`isStale()`、`verifyConcept()`（刷新 verification）、
检索面 `priorScore` 对 stale 降权。**缺的三环**：

1. **无过期清单**：stale 页只是被降权，没有人被点名去复核——腐烂静默发生。
2. **检索不排除**：stale 页仍出现在默认检索结果里（只排后），用户分不清
   「现状」与「过期未核」。
3. **过期不触发复核**：`proposeReviewQueue` 只看引用/搜索热度，不看新鲜度。

## What Changes

1. `listStaleConcepts({ limit })`：返回 stale 页按过期天数降序，行带
   `overdue_days` / `verifiedAt` / `stale_after`。
2. `GET /api/knowledge/stale?limit=`：上述清单的 HTTP 面。
3. `searchConcepts` 增加 `includeStale`（默认 false）：默认排除 stale；显式携带
   才返回且行带 `stale: true`（标而不藏）。
4. `proposeReviewQueue` 增加 stale 理由：stale 页进复核队列，reason 含
   `stale N days`；复核（verify）后移出。

## Out of Scope

- 不改 stale 判定本身的语义（仍按 frontmatter `stale_after`）。
- 不做自动改状态/自动删页——处置人拍板。
