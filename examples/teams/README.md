# 团队目录示例

两份完整的团队目录，ID 和身份都是合成的。每份都有职责（`roles/`）、团队（`team.yml`）和流转（`flows/`），用 `evoloop project plan` 核对、`project apply` 写入，步骤和空项目要分几轮见[用一个目录组成团队](../../docs/development/agent-cli.md#用一个目录组成团队)。

| 目录 | 团队 |
| --- | --- |
| `evoloop-dev/` | 开发团队：统筹、两个实现席（同一职责）、两个验收席（同一职责、同一身份，各有 Session）、架构。实现和缺陷任务交付后排一个验收席；统筹或需求点名要架构审核的任务同时排架构，架构按交付的提交给结论（通过／要改／不通过／要使用者定），只有当前提交上的“通过”才能关；没通过直接回作者；作者和检查人只在同一任务里直接说话；两个实现席共用职责，`impl` 标了 `primary`，是这个职责的常驻队列身份（两个验收席是同一身份，团队直接定它）；需求身份和所有者可以插话给统筹；统筹只收通知 |
| `tokentoearn-ops/` | 运营团队：统筹、两个群助手（同一职责，一群一个）、TokenToEarn 开发、独立体验。群助手只在自己的任务里和开发、独立体验说话，两个群之间没有通道；缺陷任务交付后必须独立体验用过才能关闭；统筹只收立即通知，其余进每日汇总 |

```sh
node apps/cli/dist/main.js role plan examples/teams/evoloop-dev/roles/dev.role.yml
evoloop project plan examples/teams/evoloop-dev --project "$PROJECT"
```

第一版限制：群消息落到哪个群助手的会话由消息连接器决定，不在这些文件里；流转的检查步只能列固定成员，“回到提问的那个群”还不能从任务推出来。
