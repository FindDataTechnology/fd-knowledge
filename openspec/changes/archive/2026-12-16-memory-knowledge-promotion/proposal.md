# memory-knowledge-promotion — 记忆经审核晋升为知识

（蓝图故事：paas-tide/product-blueprints/zhiku-knowledge.yaml `us-zk-memory-promotion`）

## Why

永忆里的好结论（多条 sources、被反复召回）现在只能靠人手重写进知库。两库之间
没有任何晋升通道：记忆会随 retention 裁剪，未晋升的结论到期即失传。

## What Changes

1. fd-knowledge 新增 `POST /api/knowledge/promote`：入参
   `{ title, body, sources: [...], promoted_from: "yongyi:<page-path>", type }`——
   在知库落一个**草稿**页（status: draft，frontmatter.sources 原样保留血统，
   frontmatter.promoted_from 记来源），并进 review queue（复用现有队列）。
2. 幂等：同 `promoted_from` 重复提交指向既有候选（返回既有 id + `duplicate: true`），
   不产生第二页。
3. 未过审核（verify）前，检索面不可见——草稿默认排除（复用 1.2 的 status 逻辑，
   本 change 以测试钉住这条不被将来改动破坏）。
4. 调用方是永忆侧 CLI（`yongyi promote <page>`，fd-memory 仓另卡）——本 change
   只交付知库的接收面 + 幂等契约。

## Out of Scope

- 不做自动晋升判断（「被召回 N 次自动晋升」是启发式，先人工提名）。
- 不搬页面正文的向量/嵌入（纯文本 + sources 血统）。
