# 贡献指南

evoLoop 当前包含正式文档、隔离实验和本机试用切片；当前能力与验证范围见[阶段路线](docs/roadmap.md#当前基线)，运行入口见[本机运行](docs/development/local-run.md)。先按本次任务选入口，再执行下面的变更流程；不要求每次通读全部设计或历史。

## 按任务选择入口

| 本次任务 | 最少阅读 | 何时再下钻 |
| --- | --- | --- |
| 通过 evoLoop Task 承接工作 | 固定 Task/context 与项目内 `.agents/skills/evoloop-workflow/SKILL.md`；写任务时加读其 `references/writing.md` | 再按下列工作类型选工程入口；普通静态 Run 与 Loop worker 按实际身份分流，不能只因有 wrapper 就提交 worker 意图。 |
| 从用户目标整理需求和待排 Task | 项目内 `.agents/skills/evoloop-requirements/SKILL.md` 与适用产品目标；登记时按 `evoloop-workflow` 核身份和命令 | 复杂关系才画总图；Leader 排序、业务执行和独立验收沿正式派单接力。 |
| 把一个新项目接入 evoLoop，或核对已接入项目还缺什么 | 项目内 `.agents/skills/evoloop-onboarding/SKILL.md` | 按它的第 0 步判断情况，再按需读[本机运行](docs/development/local-run.md)、[Agent CLI](docs/development/agent-cli.md#准备或复用受管-session)与[运行接线手册](docs/development/runtime-operations.md)。 |
| 项目 skill、任务表达或开发流程改进 | `.agents/skills/development-workflow/SKILL.md`、相关规范与真实工作样本 | 用实际消费检验改法；普通功能修复不自动触发整套规范重建。 |
| 文字、链接或导航维护 | 目标正文、[文档维护](docs/development/documentation.md)；新增、合并、改写或移出页面时加读项目内 `.agents/skills/evoloop-docs/SKILL.md` | 改变含义时读所属正式正文；调查写在任务的过程 Document，不新增研究页；不加载无关后端测试清单。 |
| 产品目标、体验或架构修订 | 受影响的产品/架构正文、[决定记录](docs/decisions.md)及[文档维护](docs/development/documentation.md) | 从引用追到相关研究；改接口时核对双方与对应验收。 |
| 前端设计、阅读路径或界面实现 | [前端文档](docs/frontend/README.md)、受影响页面说明及真实实现/测试 | 先核产品目标和共同交互；接线时查前端架构与双方合同，按变化核宽窄屏、固定修订与往返。 |
| 文档构建工具或原型行为修改 | 相关脚本/资产、现有测试、[开发规范的检查分层](docs/development/standards.md#按变更选择检查) | 只读受影响的产品路径；图、布局或交互变化按文档维护做浏览器检查。 |
| 业务实现、运行时或 connector 接入 | 对应产品目标、相关架构合同及[业务实现入口](docs/development/standards.md#开始业务实现时) | 确认尚未采纳的技术选择，再读该组件的验收项；隔离实验不等于生产实现。 |

更多页面从[文档导航](docs/README.md)查找。产品定义只给价值与判据，完整跨 Session 行为在[核心场景](docs/product/core-scenarios.md)；架构先读[总览](docs/architecture/overview.md)，再按所改对象进入合同或运行专题。一个任务的过程 Document/Task 仍保存本次要求与证据，已采纳的长期规则才进入 Git 正式正文。当前规则的证据、适用范围与交付口径集中在[开发规范](docs/development/standards.md)。

## 提出与完成变更

1. **定目标与范围。** 在当前任务或 PR 写明问题、希望改变的结果、当前责任、负责文件和可观察验收；让接手者知道第一步及交付给谁。已有 evoLoop Task 就承接其固定输入，PR 引用该 Task，不再维护一份可冲突的任务正文；未接服务的工作仍可用当前任务或 PR 承接。小修可直接准备差异；多步骤工作留简短计划与当前进度。按可独立验收的用户路径或故障边界拆 PR，不按行数或包数机械拆分。
2. **核现场并定做法。** 确认当前基线、已有改动、相关代码与证据；给多步骤工作留与风险相称的方案。仓库改动在隔离 worktree 中进行（用 `npm run worktree:new` 建，依赖按写时复制共享，约占 40 MB 而不是 0.9 GB；测试数据库放进 `test-pg` 约定的位置并按工作树命名，合并后由磁盘回收脚本收走，见[磁盘回收与测试实例约定](docs/development/local-run.md#磁盘回收与测试实例约定)），多人并行先明确文件所有权，具体边界见[协作规则](docs/development/standards.md#多-session-协作)。领域 session 可完成授权内修复。
3. **实现并同步。** 行为修复在可行时先保留失败复现，再补能检验失效的回归检查。改一个事实先改唯一正文，再改受影响引用；文档分类、过程结论纳入正式正文和公开边界见[文档维护](docs/development/documentation.md)。提交前审阅集成差异，剔除无关改动。
4. **按范围验证。** 使用[检查分层](docs/development/standards.md#按变更选择检查)，文档具体命令只在[文档检查与构建](docs/development/documentation.md#文档检查与构建)维护。检查失败先解决或说明阻断，不以未运行的未来验收冒充通过。
5. **经 PR 审阅和合入。** 由 Task 产出的 PR 在描述里写 `Task 编号`，其交付的技术证据写 `#PR号 头提交前缀`（如 `#352 975b569d`），这样合并入口 `scripts/release/merge-gate.mjs` 才能核对“当前头已验收”；推送新提交后需重新交付，GitHub 的“Update branch”不算新增内容（详见[合并入口](docs/development/standards.md#共享主分支与审阅)）。共享 `main` 的功能与维护改动从 topic branch 提交聚焦 PR，附目标、实际检查、未验证项及 head/base；自审 PR 并处理发现的问题，按[共享主分支与审阅](docs/development/standards.md#共享主分支与审阅)核当前 head 的必要检查和独立审阅，head 改变时复核受影响差异，再正常合入。不绕过 hook/CI，不直接推送、强推或删除 `main`；紧急例外须先有具体授权并记录理由、影响和恢复。无仓库改动的报告任务不制造空 PR。
6. **回读交付结果。** 核对实际 merge commit、`main` 对应检查及部署或试用环境版本；按[证据与交付](docs/development/standards.md#证据与交付)报告改动、固定产物、执行者、已做检查、未知项、使用入口和下一责任。任务验收、合入、构建、部署和实际使用分别记录；运行结束不代替验收。若工程动作不在当前执行者权限内，按[CLI 工程交接](docs/development/agent-cli.md#仓库工程任务与动作交接)记录精确待承接动作与实际执行者。

项目专用技能的位置和安装边界见 [AGENTS.md](AGENTS.md)，不因完成任务而自动扩大安装范围。
