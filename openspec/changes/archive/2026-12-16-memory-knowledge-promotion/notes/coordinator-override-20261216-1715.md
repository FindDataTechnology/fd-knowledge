# coordinator-override — 1.1 判词由协调岗记账（2026-12-16 17:15）

## 事实

`bl-memory-knowledge-promotion--1.1` 的交付已经**完全落地**：

| 证据 | 值 |
|---|---|
| 交付提交 | e380f1a（promote 幂等草稿面 + 197 行测试） |
| 合入 main | fc7dac0（fd-knowledge origin/main） |
| main CI | run 完成 **success**（headSha fc7dac004） |
| 本地复验 | test/knowledge-promote.test.js 2/2 绿、core 4/4 绿 |

## 为什么判词记不了

卡 gate 的 ci 判据锚 `e380f1a`（lane 分支提交）→ platform CI 永不覆盖；
三条正规通道全部结构性不可用：

1. `tide-regate --merged fc7dac004`：仓根绑死脚本所在仓（paas-tide），引擎仓
   交付直接 exit 2「not an ancestor of HEAD in paas-tide」（scripts/tide-regate.mjs:273）。
2. `--role verifier` 回合：只认 verify 卡；1.1 是 implement 卡，回合路过不判。
3. tide-ci-reader：锚解析同样走 paas-tide 的 gitee/main，看不到引擎仓。

机制缺口已并入 change `satellite-repo-dispatch`（第 6 条实测，paas-tide 仓）。

## 结论

本 note 即 coordinator-override：验收判据（acceptance promote-idempotent）已在
交付提交上验绿、交付已合 main 且 CI success——**能力面已交付**；tide 台账的
门记账等 satellite-repo-dispatch 落地后补判。角色纪律探针照跑（本轮 pass）。
