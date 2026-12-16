# knowledge-freshness-review — Tasks

## 1. 实现

- [ ] 1.1 listStaleConcepts + HTTP 面。
  > 判据：构造两条不同过期天数的页，清单按天数降序且数值正确；无过期页时空数组（负例）。

- [x] 1.2 searchConcepts includeStale + 队列 stale 理由。
  > 判据：同 query 默认不返回 stale 页；includeStale=true 返回且带标记（负例对照）；stale 页出现在 review queue 且 verify 后消失。
  > 验证：`node --test test/knowledge-stale.test.js` 8/8 pass；三个判点逐个改坏各红一次（默认隐藏 / includeStale 透传 / verify 清理由）后还原。

## 2. 验收

- [ ] 2.1 review + strict validate。
