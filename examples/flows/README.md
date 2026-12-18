# 流转 YAML 示例

两份合成示例，各配一份团队文件。完整的团队目录（职责、团队、流转一起）见 [`examples/teams/`](../teams/README.md)。Flow 的每一步写团队成员名，所以先有团队，再写流转。格式、命令和引擎接入点见[智能体命令](../../docs/development/agent-cli.md#用-yaml-写流转)和[流转合同](../../docs/architecture/contracts.md#流转-flow)。

| 文件 | 说明 |
| --- | --- |
| `dev-team.team.yml`、`dev-team.flow.yml` | 开发团队：实现和缺陷任务交付后，同时排一个验收席（`check` 或 `check-2`，引擎选一个；两席是同一个验收身份的两个 Session，项定给选中的那席，返工回到看过的那席）和架构；任一没通过回作者；30 分钟没开工、同一判据第二次被打回、来回三轮，各给统筹一条立即通知 |
| `tokentoearn-ops.team.yml`、`tokentoearn-ops.flow.yml` | TokenToEarn 运营团队：群助手提的问题交开发，交付后排独立用户核对和群助手；任一没通过回开发；2 小时没开工找统筹 |

```sh
node apps/cli/dist/main.js flow plan examples/flows/dev-team.flow.yml
node apps/cli/dist/main.js flow plan examples/flows/tokentoearn-ops.flow.yml
```

第一版的两个限制写在这里，免得误用：

- 检查步骤同时排队，不分先后。运营团队“先用户核对、再回群助手”的顺序，第一版表达成两步并行。
- 一步只能列固定成员。有多个群时，“回到提问的那个群”还不能从任务推出来，示例只列了一个群助手。
