# memory-knowledge-promotion — Tasks

## 1. 实现

- [ ] 1.1 POST /api/knowledge/promote + 幂等 + 草稿进队列。
  > 判据：promote 后页存在且 status=draft、sources/promoted_from 齐全；重复 promote 返回同一 id；默认检索不可见、review accept 后可见。

## 2. 验收

- [ ] 2.1 review + strict validate。
