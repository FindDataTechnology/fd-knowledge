# fd-knowledge (知库)

可独立安装的知识库核心与存储端口。支持 Markdown 为源的知识管理、全文检索、链接图谱、人工审核流程、以及 MCP/HTTP 双协议暴露。

产品站：<https://knowledge.finddatatech.cloud>（中文：<https://knowledge.finddatatech.cloud/zh-CN/>）。

## Implementation language

Shipped in plain JavaScript ES modules, not TypeScript. The working knowledge core in `paas` is JS; a prior TypeScript port never compiled (~80 errors) and added no behavior. This package is a mechanical extraction of that JS with an injected storage port and injected data roots, so JS keeps the extraction provable and the install dependency-free at runtime (SQLite via `node:sqlite`).

## 特性

- **Markdown 为源**：概念以带 YAML frontmatter 的 `.md` 文件存储，Git 友好
- **SQLite 索引**：better-sqlite3 或 Node 内置 sqlite，重建即可恢复
- **存储端口化**：核心不依赖具体数据库，提供两个实现（better-sqlite3 / node:sqlite）
- **全文检索**：FTS5 unicode61 + trigram，CJK 友好，LIKE 兜底
- **链接图谱**：反链、正链、相关引用，支持重命名时自动重写
- **信任分层**：unverified → machine-confirmed → human-reviewed，agent 重写自动降级
- **生命周期**：draft / stable / deprecated + superseded_by 替代链
- **双协议**：HTTP REST API + MCP (stdio / streamable-http)
- **CLI**：`knowledge serve | mcp | lint | rebuild | export | import | digest | attest | map`
- **零依赖模式**：`KNOWLEDGE_ZERO_DEP=1` 使用 Node 内置 sqlite，无需编译

## 快速开始

```bash
# 安装
npm i fd-knowledge

# 启动 HTTP 服务
npx knowledge serve

# 或启动 MCP 服务（stdio，供 dsh 等宿主挂载）
npx knowledge mcp
```

### 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `KNOWLEDGE_DIR` | `./knowledge` | 知识包目录（Markdown 源文件） |
| `KNOWLEDGE_SHARED_DIR` | — | 团队共享包目录（可选） |
| `KNOWLEDGE_PUBLIC_DIR` | — | 公开发布目录（可选） |
| `DB_PATH` | `./knowledge.db` | SQLite 数据库路径 |
| `KNOWLEDGE_ZERO_DEP` | `0` | `1` = 用 node:sqlite，`0` = better-sqlite3 |
| `PORT` | `3030` | HTTP 端口 |
| `MCP_HTTP_PORT` | `0` | MCP HTTP 端口（>0 启用 streamable-http） |
| `AUTH_MODE` | `none` | `forward_auth` 启用代理身份透传 |

## 知识包结构

```
knowledge/
├── index.md          # 自动生成的地图（保留文件，勿手改）
├── log.md            # 保留文件
├── decisions/
│   └── refund.md     # 概念文件
└── notes/
    └── meeting.md
```

### Frontmatter 规范（OKF v0.3）

```yaml
---
type: Decision          # 必填：Tutorial/Howto/Reference/Explanation/Decision/Note/MOC/Runbook/Index/Attested Computation/Source
title: Refund Policy    # 标题
description: How refunds work  # 推荐
status: stable          # draft/stable/deprecated（默认 stable）
tags: [finance, policy] # 可选
superseded_by: /decisions/refund-v2.md  # 废弃时的替代目标
generated:
  by: human:alice       # human: / team: / process: / agent:name
  at: 2024-01-01T00:00:00Z
verified:               # 审核事件（仅 human: 计入 human-reviewed）
  - by: human:bob
    at: 2024-01-02T00:00:00Z
stale_after: 2025-01-01T00:00:00Z  # 过期时间
---
正文 Markdown...
```

## HTTP API

```bash
# 列出概念类型
GET /api/knowledge/types

# 列出概念
GET /api/knowledge/pages?includeBody=false

# 获取单个概念
GET /api/knowledge/pages/:id

# 创建概念（需 human actor）
POST /api/knowledge/pages
{ "type": "Note", "title": "New", "description": "...", "body": "...", "space": "notes" }

# 更新概念
PUT /api/knowledge/pages/:id
{ "status": "stable", "body": "..." }

# 删除概念
DELETE /api/knowledge/pages/:id

# 人工审核（需 forward_auth 或 AUTH_MODE=none）
POST /api/knowledge/pages/:id/verify

# 添加/移除链接
POST /api/knowledge/pages/:id/links
{ "to": "target-id", "remove": false }

# 搜索
POST /api/knowledge/search
{ "query": "refund", "limit": 10, "includeDeprecated": false }

# 批量操作
POST /api/knowledge/bulk
{ "ids": ["a", "b"], "action": "status", "status": "stable" }

# 重命名（含链接重写）
POST /api/knowledge/rename
{ "oldId": "old", "newId": "new", "keepStub": true }

# 导出/导入 bundle
GET  /api/knowledge/export
POST /api/knowledge/import  (body: gzipped tar)

# 知识地图
GET /api/knowledge/map

# 指标
GET /api/knowledge/metrics

# 运行维护摘要
POST /api/knowledge/digest/run

# 证明计算
GET  /api/knowledge/computations
POST /api/knowledge/pages/:id/attest
{ "inputs": { "type": "Decision" } }
```

## MCP 工具

```json
{
  "name": "read_page",
  "description": "Read a knowledge concept by id",
  "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
}
{
  "name": "write_page",
  "description": "Create or update a knowledge concept",
  "inputSchema": { "type": "object", "properties": { "id": {}, "type": {}, "title": {}, "description": {}, "body": {}, "space": {}, "status": {} } }
}
{
  "name": "verify_page",
  "description": "Record human review (requires human actor)",
  "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
}
{
  "name": "link_pages",
  "description": "Add/remove link between concepts",
  "inputSchema": { "type": "object", "properties": { "from": {}, "to": {}, "remove": {} }, "required": ["from", "to"] }
}
{
  "name": "search_pages",
  "description": "Search concepts by keyword",
  "inputSchema": { "type": "object", "properties": { "query": {}, "limit": {}, "includeDeprecated": {} }, "required": ["query"] }
}
{
  "name": "list_pages",
  "description": "List concepts",
  "inputSchema": { "type": "object", "properties": { "includeBody": {}, "scope": { "enum": ["own", "shared", "all"] } } }
}
{
  "name": "rebuild_index",
  "description": "Rebuild search index from Markdown",
  "inputSchema": { "type": "object", "properties": {} }
}
{
  "name": "get_health",
  "description": "Run lint and return health report",
  "inputSchema": { "type": "object", "properties": {} }
}
```

### mcp.json 示例

```json
{
  "mcpServers": {
    "knowledge": {
      "command": "npx",
      "args": ["knowledge", "mcp"],
      "env": {
        "KNOWLEDGE_DIR": "/path/to/knowledge",
        "DB_PATH": "/path/to/knowledge.db"
      }
    }
  }
}
```

## CLI

```bash
knowledge serve              # 启动 HTTP 服务
knowledge mcp                # 启动 MCP (stdio)
knowledge mcp --http-port 3031  # 启动 MCP (streamable-http)
knowledge lint               # 检查包健康
knowledge lint --json        # JSON 输出
knowledge rebuild            # 重建索引
knowledge export -o bundle.tar.gz
knowledge import bundle.tar.gz --mode overwrite
knowledge digest             # 运行维护摘要
knowledge attest decisions/refund --inputs '{"type":"Decision"}'
knowledge map                # 生成 index.md
```

## 存储端口

核心通过 `StoragePort` 接口访问持久状态，提供两个实现：

### host-adapter (better-sqlite3)
```js
import { createHostAdapter } from "fd-knowledge/ports";
const port = createHostAdapter({ dbPath: "./knowledge.db" });
```

### zero-dep-adapter (node:sqlite)
```js
import { createZeroDepAdapter } from "fd-knowledge/ports";
const port = createZeroDepAdapter({ dbPath: "./knowledge.db" });
// 需要 Node 22+ 且启用 --experimental-sqlite
```

两个实现通过同一套测试验证等价性。

## 在 paas 中集成

```js
// paas 侧：依赖 fd-knowledge，仅保留薄接线
import { createHostAdapter } from "fd-knowledge/ports";
import { createKnowledgeHttpApp } from "fd-knowledge/http";
import { createMcpServer } from "fd-knowledge/mcp";

const port = createHostAdapter({ dbPath: process.env.DB_PATH });
const app = createKnowledgeHttpApp({ storagePort: port, knowledgeDir: process.env.KNOWLEDGE_DIR });
// app 已包含所有 /api/knowledge/* 路由
```

版本对齐：`scripts/check-knowledge-pkg.mjs` 对比运行时版本与发布清单，错配非零退出。

## 部署

### Docker
```bash
docker build -t fd-knowledge .
docker run -d \
  -v /host/knowledge:/app/knowledge \
  -v /host/knowledge.db:/app/knowledge.db \
  -p 3030:3030 \
  fd-knowledge
```

### Kubernetes
```yaml
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
      - name: knowledge
        image: ghcr.io/finddatatechnology/fd-knowledge:latest
        env:
        - name: KNOWLEDGE_DIR
          value: /data/knowledge
        - name: DB_PATH
          value: /data/knowledge.db
        volumeMounts:
        - name: knowledge-data
          mountPath: /data
      volumes:
      - name: knowledge-data
        persistentVolumeClaim:
          claimName: knowledge-pvc
```

## 开发

```bash
# 安装依赖
npm ci

# 构建（复制 src -> dist）
npm ci

# 运行测试（两种存储端口各跑一遍）
npm test
KNOWLEDGE_ZERO_DEP=1 npm test

# 启动 HTTP 服务
npm run serve

# 启动 MCP stdio
node dist/mcp/index.js
```

## 许可证

MIT © FindDataTechnology