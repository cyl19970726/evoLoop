# evoLoop

**让项目从真实工作中形成认识，用认识推动下一步，再用实际效果改进产品、方法和 Agent 分工。**

当一个人与多个 Agent 一起推进项目，常要反复补背景、催接续；交付已经完成，却可能没有被真实使用，后续又重复旧理解。evoLoop 希望把这些断开的部分接起来：从目标形成有依据的工作，检查产物是否真的有用，再改变下一步和协作分工。

产品沿**认知演进、协作执行**两个维度展开，由四部分共同支撑：**认知循环、动态多 session、任务与状态机、外置 LLM Wiki 与有效性评价**。认知循环产生有依据的下一步，协作机制将它落实，实际使用结果再修订认识。

**人类与 Agent 使用不同入口，接续同一份工作。** 人从工作台观察进展、依据和结果，在既有 Agent 会话中沟通；Agent 按项目业务 skill＋CLI 读取固定依据、执行并核对，人再回看变化。人工直接操作按需保留，权限内工作不要求人逐步确认，也不要求 Agent 点击 GUI。入口与恢复见[日常接力](docs/product/core-scenarios.md#人和-agent-怎样在两类入口间接力)及[业务技能与 CLI](docs/development/agent-cli.md)。

当前由一台常驻主机上的实例承接本项目的真实工作：PostgreSQL 保存目标、任务、过程文档、交付、使用观察、职责与日程，协调 API、CLI 和 React 工作台可操作，登记了九个试行 Role，Leader 是系统职责，其余是业务职责；2026-11-26 起各岗位由 GPT 会话承接，11-27 起这台主机进入排空、准备换机，现状见[当前组织](docs/roadmap.md#当前组织)。哪些能力已在新实例上用过、哪些做好了还没用过（例如即时输入、受管压缩、Task 每日复制），以及外置 Wiki 尚未在新实例部署，见[当前基线](docs/roadmap.md#当前基线)；真人整体体验、飞书真实租户与生产级可靠性未验。部署形态见[部署与迁移](docs/architecture/deployment.md)，运行方式见[本机运行](docs/development/local-run.md)。

## 从这里开始

第一次了解产品，按[完整理解路径](docs/README.md#第一次完整理解产品)阅读：**问题和使用者 → 从目标到首次有效交付的故事 → 对象与机制 → 人和 Agent 的日常接力 → 人的工作台/交互 → 效果与阶段**。已有具体工作则用[任务入口](docs/README.md#按眼前任务进入)查阅；目标产品的完整体验与当前可用能力分开说明。

| 你想了解什么 | 文档 |
| --- | --- |
| 产品是什么、解决谁的什么问题、如何验收 | [产品定义](docs/product/definition.md) |
| 一个目标怎样成为首次被实际使用的成果 | [完整旅程与对象](docs/product/definition.md#从一个目标走到第一次有效交付) |
| 现在可以体验什么，这一轮先做多小 | [当前阶段](docs/roadmap.md#当前基线) · [当前阶段的一个小任务](docs/roadmap.md#当前阶段的一个小任务) |
| 已有具体问题，最少应读哪些章节 | [按眼前任务进入](docs/README.md#按眼前任务进入) |
| Agent 怎样通过业务 skill＋CLI 取得任务、执行和核对 | [日常接力](docs/product/core-scenarios.md#人和-agent-怎样在两类入口间接力) · [业务技能与 CLI](docs/development/agent-cli.md) |
| 工作台怎样帮助查依据、作决定和看后果 | [项目工作台](docs/product/workbench.md) |
| 四部分怎样共同推动下一步、何时继续或停止 | [四部分支撑机制](docs/product/definition.md#两个维度四个组成部分) |
| 认识怎样进入 Wiki、被使用及证明有效 | [Wiki 建设与有效性评价](docs/product/wiki-evaluation.md) |
| Dogfood、新需求、日常讨论和定时工作如何接续 | [核心场景](docs/product/core-scenarios.md) |
| 包怎样分层，怎样集成 Codex | [包架构](docs/architecture/packages.md) · [Codex 接入](docs/architecture/codex-integration.md) |
| Session 怎样运行与恢复，Codex 与 Claude 有何不同 | [Session 运行时](docs/architecture/session-runtime.md) |
| 常驻实例怎样部署、发布和迁移 | [部署与迁移](docs/architecture/deployment.md) |
| 选择什么语言与核心技术，集成或修改哪个 Wiki | [技术选型与 Wiki 改造](docs/architecture/technology-selection.md) |
| 任务、需求文档、Wiki 和外部平台怎样连起来 | [项目数据与 Connector](docs/architecture/project-data.md) |
| 层级、组件、数据归属和失败恢复 | [架构总览](docs/architecture/overview.md) |
| 任务、会话、知识和交接的最小接口语义 | [接口与协作合同](docs/architecture/contracts.md) |
| 如何开展开发、验证和文档维护 | [开发规范](docs/development/standards.md) · [文档维护](docs/development/documentation.md) |
| 运行机制怎样打开、核对和回退 | [运行接线手册](docs/development/runtime-operations.md) |
| 哪些方向已确定、哪些仍需验证 | [决定记录](docs/decisions.md) · [阶段路线](docs/roadmap.md) |
| 与觉察的关系、知识底座试验结果 | [来源与演进](docs/references/lineage.md) · [验证摘要](docs/references/validation-summary.md) |
| 选型探索、实验方法、完整结果与改造建议 | [研究与探索](docs/research/README.md) |

完整导航见 [docs](docs/README.md)。开始贡献请读 [CONTRIBUTING](CONTRIBUTING.md)；Agent 的项目入口为 [AGENTS](AGENTS.md)。

## 当前边界

- **分工随项目演进。** 同一 Role 加不加 Session 由 Leader 按每日评估决定，一次只增减一个；新的长期 Role 由 Evocation 依据实际工作、成果和使用反馈提出并试行。同职责换会话不等于新角色。
- **各领域都形成和使用认识。** 业务 session 可以发现并解决问题；专门认知 session 综合认识、推动下一阶段并承担初期 Wiki 维护。
- **evoLoop 管理主数据，飞书提供协作入口。** PostgreSQL 保存任务、日程、原生需求文档及关系；connector 映射外部视图和受控编辑，Wiki 与 Git 正文仍各有权威。
- **认知保存在开发仓库外。** 独立 Markdown vault 或知识服务都可；仓库保存代码、正式产品/架构/规范、接入配置和可公开的研究报告。
- **阶段结束要实际使用。** 看交付是否有效、哪些判断需要改、下一阶段为什么值得做。

## 阅读 HTML 文档

使用 Node.js 24.x，在仓库根目录运行：

```bash
npm ci
npm run docs:check
npm run docs:build
```

打开生成的 `site/index.html`，即可离线阅读。Markdown 是正文来源，HTML 是可重建视图；生成目录不提交。发布内容由 `docs/site.json` 显式列出，可发布文档默认公开。项目子域名、托管与自动发布仍待实施。

仓库地址：[cyl19970726/evoLoop](https://github.com/cyl19970726/evoLoop)。本地历史归档、实验知识库、凭据与运行日志不属于公开仓库内容。
