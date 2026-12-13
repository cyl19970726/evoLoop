// Component sample page (/ui): every @evoloop/ui component in its states, on fake data, in light and dark.
// It is the only visual reference for components; docs do not carry component screenshots.
import * as React from "react";
import { ContextPanelColumn, ContextPanelContent, ContextPanelProvider, useContextPanel } from "../../shared/ui/ContextPanel";
import { Bell, Copy, MoreHorizontal, Pencil, Plus, Settings, Trash2 } from "lucide-react";
import {
  AgentAvatar, Badge, Button, Checkbox, CollapsibleRow, ConfirmDialog, CountDot, Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState, ErrorState, Field,
  HoverCard, HoverCardContent, HoverCardTrigger, IconButton, Input, ListRow, LoadingState, Logo, Notice, PersonAvatar, RefreshingIndicator, Sheet,
  RadioGroup, RadioGroupItem, SheetContent, SheetDescription, SheetTitle, SheetTrigger, StatusTag, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, Tooltip, TooltipContent,
  TooltipProvider, TooltipTrigger, UnknownState, type StatusTone,
  AgentMessage, Composer, LiveStatusLine, Mention, MessageBubble, NestedActivity, QuestionCard, QueuedMessages, TodoList, ToolSummary, TurnSummary,
  type ComposerAgent, type ComposerAttachment, type ComposerCommand, type QueuedMessage,
  AvatarPlaceholder, Chip, DayBars, Icon, IconTile, Meter, Ring, StackedBar, StatusDot, Steps, TimeAxis, Timeline, UnitGrid, Waypoints, iconNames, roleToneAt, roleToneFor, roleTones,
  type AgentPresence, type IconName, type Tone,
} from "@evoloop/ui";
import { dutyGlyph } from "../../shared/dutyGlyph";
import { claimThemeForSample } from "../../shared/theme";
import { sampleAgent, sampleAgents, sampleCommands, sampleInbox, samplePerson, sampleTasks, sampleTodos, type SampleAgent } from "../../shared/fixtures";

type Theme = "light" | "dark";

/** A sample agent as the workbench draws one: its duty's colour and figure (shared/dutyGlyph.ts), a square on the text colour for the system layer. */
function Avatar({ agent, size }: { agent: SampleAgent; size?: number }) {
  const glyph = agent.system === "leader" ? "leader" : dutyGlyph({ title: agent.role });
  return <AgentAvatar glyph={glyph} tone={agent.system ? "ink" : roleToneFor(agent.roleId)} shape={agent.system ? "square" : "circle"} size={size} />;
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-background p-6">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="m-0 text-heading font-semibold leading-(--leading-tight)">{title}</h2>
        {note && <span className="text-label text-muted-foreground">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 md:grid-cols-[120px_minmax(0,1fr)] md:items-center">
      <span className="text-label text-muted-foreground">{label}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

const tones: { tone: StatusTone; label: string; detail?: string }[] = [
  { tone: "progress", label: "进行中" }, { tone: "waiting", label: "待验收" }, { tone: "blocked", label: "受阻", detail: "依据待复核" },
  { tone: "done", label: "已完成" }, { tone: "idle", label: "待办" }, { tone: "unknown", label: "状态未核对" }, { tone: "history", label: "历史承接" },
];

/** The shell's right column on fake data: default facts from the page, objects opened beside them. */
function PanelSample() {
  return <ContextPanelProvider space="work">
    <div className="relative flex overflow-hidden rounded-lg border border-border bg-background">
      <div className="min-w-0 flex-1 p-4 text-small">
        <p className="mb-3 text-text-secondary">中间是正在读的对象。点下面的链接，对象在右栏打开，中间不动。这一页的右栏声明默认宽度 300px（统筹安排的画法）；拖过以后按页记住拖的宽度。</p>
        <PanelOpeners />
      </div>
      <ContextPanelColumn embedded />
    </div>
    <ContextPanelContent defaultWidth={300}>
      <dl className="flex flex-col gap-3 text-small" data-panel-sample="">
        <div><dt className="text-muted-foreground">状态</dt><dd><StatusTag tone="progress" label="进行中" /></dd></div>
        <div><dt className="text-muted-foreground">对账阶段</dt><dd>待验收 · 第 2 版</dd></div>
        <div><dt className="text-muted-foreground">承接智能体</dt><dd>功能开发 · 已接受</dd></div>
      </dl>
    </ContextPanelContent>
  </ContextPanelProvider>;
}

function PanelOpeners() {
  const panel = useContextPanel();
  const open = (id: string, title: string) => panel?.openInPanel({ id, title, href: "/ui",
    render: () => <div className="text-small"><p className="mb-2 font-medium">{title}</p><p className="text-text-secondary">右栏里打开的对象，可以关闭，或点“在中间打开”切过去。</p></div> });
  return <ul className="flex flex-col gap-1.5">
    {["需求总图", "编排总览", "交付说明 第 3 版", "依据：接口约定", "测试报告", "复盘记录"].map((title, index) =>
      <li key={title}><Button variant="link" onClick={() => open(`doc-${index}`, title)}>{title}</Button></li>)}
  </ul>;
}

/** Actions written as links, rows and tabs that pick what is shown, checkboxes, radios and the confirmation dialog. */
function ChoiceSample() {
  const [stage, setStage] = React.useState("s1");
  const [tab, setTab] = React.useState("facts");
  const [columns, setColumns] = React.useState({ owner: true, due: false });
  const [version, setVersion] = React.useState("latest");
  const [confirming, setConfirming] = React.useState(false);
  const [cleared, setCleared] = React.useState(false);
  const stages = [["s1", "里程碑一 · 接入新外壳"], ["s2", "里程碑二 · 右栏与抽屉"], ["s3", "里程碑三 · 组件收口"]] as const;
  const tabs = [["facts", "信息"], ["doc", "对账规则"], ["task", "右栏信息核对"]] as const;
  return <>
    <Row label="文字链接">
      <span className="text-label text-text-secondary">后面一页没有读回。<Button variant="link" className="underline">重试这一页</Button></span>
      <Button variant="link" className="text-label">在右栏核对固定原件</Button>
      <Button variant="link" disabled className="text-label">读取中…</Button>
    </Row>
    <Row label="可选中的行">
      <div className="flex w-full max-w-xs flex-col gap-0.5 rounded-lg bg-sunken p-2">
        {stages.map(([id, label]) => <Button key={id} variant="row" aria-pressed={stage === id} className="px-3 py-2 text-small" onClick={() => setStage(id)}>{label}</Button>)}
      </div>
    </Row>
    <Row label="页签条">
      <div role="tablist" aria-label="右栏内容（样例）" className="flex gap-1">
        {tabs.map(([id, label]) => <Button key={id} role="tab" variant="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</Button>)}
      </div>
    </Row>
    <Row label="复选与单选">
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-caption text-muted-foreground">附加列</legend>
        <label className="flex items-center gap-2 text-label"><Checkbox checked={columns.owner} onCheckedChange={checked => setColumns(value => ({ ...value, owner: checked === true }))} />承接智能体</label>
        <label className="flex items-center gap-2 text-label"><Checkbox checked={columns.due} onCheckedChange={checked => setColumns(value => ({ ...value, due: checked === true }))} />截止时间</label>
        <label className="flex items-center gap-2 text-label text-muted-foreground"><Checkbox checked disabled />任务名称（总是显示）</label>
      </fieldset>
      <RadioGroup aria-label="完整正文用哪一版" value={version} onValueChange={setVersion}>
        <span className="text-caption text-muted-foreground">完整正文用哪一版</span>
        <label className="flex items-center gap-2 text-label"><RadioGroupItem value="latest" />用最新内容</label>
        <label className="flex items-center gap-2 text-label"><RadioGroupItem value="mine" />用我的版本（覆盖别人的修改）</label>
      </RadioGroup>
    </Row>
    <Row label="确认弹窗">
      <Button size="compact" variant="ghost" onClick={() => setConfirming(true)}>清空草稿</Button>
      {cleared && <span className="text-caption text-muted-foreground">草稿已清空（样例，不保存任何内容）</span>}
      <ConfirmDialog open={confirming} title="清空没保存的知识候选草稿？" description="标题、正文、来源与关系都会清空，不能恢复。" confirmLabel="清空"
        cancelLabel="保留草稿" danger onConfirm={() => { setConfirming(false); setCleared(true); }} onCancel={() => setConfirming(false)} />
    </Row>
  </>;
}

function ConversationSample() {
  const dev = sampleAgent("agent-dev-1")!;
  const arch = sampleAgent("agent-arch-1")!;
  const review = sampleAgent("agent-review")!;
  const [draft, setDraft] = React.useState("");
  const [answer, setAnswer] = React.useState<string | undefined>(undefined);
  const [queue, setQueue] = React.useState<QueuedMessage[]>([{ id: "q-1", text: "窄屏下速览改成从底部升起" }]);
  const [attachments, setAttachments] = React.useState<ComposerAttachment[]>([{ id: "task-1", label: "任务 · 右栏信息核对", kind: "task" }]);
  const [running, setRunning] = React.useState(true);
  const agents: ComposerAgent[] = sampleAgents
    .filter(agent => agent.id !== dev.id && agent.system !== "review")
    .map(agent => ({ id: agent.id, name: agent.name, state: agent.state, delivery: agent.tone === "idle" ? "now" : "queued", system: agent.system === "leader", avatar: <Avatar agent={agent} size={28} /> }));
  const commands: ComposerCommand[] = sampleCommands.map(command => ({ ...command }));

  return (
    <div className="mx-auto flex w-full max-w-[680px] flex-col gap-4">
      <span className="self-center text-caption text-muted-foreground">今天 14:52</span>
      <MessageBubble>先把时间线接上 Claude 运行时，子智能体的内容要能缩进显示。</MessageBubble>
      <AgentMessage><p>好的。我先看适配器现在记录了哪些条目，再决定合同里的父子字段怎么加。</p></AgentMessage>
      <ToolSummary card defaultOpen summary="执行了 2 个指令、读了 1 个文件" steps={[
        { text: "读取 packages/adapter-claude-agent-sdk/src/history.ts", verb: "读取", target: "packages/adapter-claude-agent-sdk/src/history.ts", icon: <Icon name="file" size={16} /> },
        { text: "执行命令", verb: "执行命令", icon: <Icon name="terminal" size={16} />, meta: "类型错误 2 处", failed: true },
        { text: "正在改导航表", verb: "正在改导航表", icon: <Icon name="pencil" size={16} />, running: true },
      ]} />
      <NestedActivity avatar={<Avatar agent={review} size={18} />} summary="子智能体 · 代码审查 · 执行了 2 个指令">
        <AgentMessage><p>原有记录没有保留父子关系，子消息在读取时被丢弃。</p></AgentMessage>
      </NestedActivity>
      <AgentMessage><p>审查发现原有记录没有保留父子关系。我会在合同里加 <code>parentEntryId</code>，再补上 Claude 的历史读取。</p></AgentMessage>
      <QuestionCard
        question="子智能体的内容默认怎样显示？"
        options={[{ key: "A", label: "折叠成一行，点开再看" }, { key: "B", label: "展开显示前三条" }, { key: "C", label: "全部展开" }]}
        note="只有项目负责人能回答 · 今天 18:00 前有效"
        answer={answer}
        onSubmit={setAnswer}
      />
      <MessageBubble footer={<><Avatar agent={arch} size={16} /><span>已转给架构 · 对方空闲，已送达</span></>}>
        <Mention name="架构" /> 右栏的数据结构是否需要改合同，请你看一下
      </MessageBubble>
      <TurnSummary produced="改了 3 个文件" delivered="合同草案第 1 版" next="下一步等架构回复" />
      {running && <LiveStatusLine avatar={<Avatar agent={dev} size={20} />} text="正在运行单元测试" elapsed="1 分 04 秒" />}
      <div className="flex flex-col gap-2.5 pt-2">
        <TodoList items={sampleTodos.map(todo => ({ ...todo }))} />
        <QueuedMessages items={queue} onCancel={id => setQueue(items => items.filter(item => item.id !== id))} onEdit={id => { const item = queue.find(entry => entry.id === id); if (item) { setDraft(typeof item.text === "string" ? item.text : ""); setQueue(items => items.filter(entry => entry.id !== id)); } }} />
        <Composer
          heading="发给功能开发"
          rows={2}
          value={draft}
          onChange={setDraft}
          running={running}
          onStop={() => setRunning(false)}
          onSend={text => { if (running) setQueue(items => [...items, { id: `q-${Date.now()}`, text }]); setDraft(""); }}
          attachments={attachments}
          onRemoveAttachment={id => setAttachments(items => items.filter(item => item.id !== id))}
          onAttach={() => setAttachments(items => items.some(item => item.id === "doc-1") ? items : [...items, { id: "doc-1", label: "文档 · 对账规则", kind: "document" }])}
          commands={commands}
          skillScope="功能开发可用"
          onPickCommand={command => { if (command.kind === "skill") setAttachments(items => [...items.filter(item => item.kind !== "skill"), { id: command.id, label: `技能 · ${command.name}`, kind: "skill" }]); if (command.id === "command-stop") setRunning(false); }}
          agents={agents}
          meta={<><span>Claude Opus</span><span>上下文 42%</span><span>{queue.length} 条排队</span><span>{running ? "回车排到下一轮 · Esc 停止" : "回车发送"}</span></>}
        />
      </div>
    </div>
  );
}

/** One labelled cell of a sample grid: the figure above, what it shows below. */
function Cell({ caption, children, className }: { caption: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-raised p-4 ${className ?? ""}`}>
      {children}
      <span className="mt-auto text-caption text-muted-foreground">{caption}</span>
    </div>
  );
}

function IconSample() {
  return <>
    <ul className="grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-6 lg:grid-cols-8">
      {iconNames.map(name => (
        <li key={name} className="flex flex-col items-center gap-1.5 text-center">
          <Icon name={name} size={name === "tray" ? 36 : 22} className={name === "tray" ? "text-idle" : "text-text-secondary"} />
          <span className="text-caption text-muted-foreground">{name}</span>
        </li>
      ))}
    </ul>
    <Row label="尺寸">
      {[16, 20, 22].map(size => <span key={size} className="inline-flex items-center gap-1.5 text-label text-text-secondary"><Icon name="work" size={size} />{size}px</span>)}
    </Row>
    <Row label="带淡填充的">
      {(["today", "work", "team", "shield-check"] as const).map(name => <Icon key={name} name={name} size={22} />)}
      <span className="text-label text-muted-foreground">窄屏底部标签里，不在的空间不带填充：</span>
      {(["today", "work", "team"] as const).map(name => <Icon key={name} name={name} size={22} filled={false} className="text-muted-foreground" />)}
    </Row>
    <Row label="跟着文字的颜色">
      <span className="inline-flex items-center gap-1.5 text-label text-running"><Icon name="progress" size={16} strokeWidth={2.4} spin />进行中</span>
      <span className="inline-flex items-center gap-1.5 text-label text-warning"><Icon name="warning" size={16} />回看日已过 5 天</span>
      <span className="inline-flex items-center gap-1.5 text-label text-text-secondary"><Icon name="check" size={16} className="text-idle" />已完成</span>
    </Row>
  </>;
}

const todoKinds: { icon: IconName; tone: Tone; title: string; kind: string }[] = [
  { icon: "shield-check", tone: "teal", title: "核心布局设计说明的同步修订", kind: "待我验收" },
  { icon: "branch", tone: "violet", title: "7 个职责的试行已过回看日，去留待定", kind: "待我决定" },
  { icon: "message-question", tone: "amber", title: "方案审阅在等你回一个问题", kind: "待我决定" },
  { icon: "help", tone: "blocked", title: "一次提交没有收到回包", kind: "结果未知的操作" },
];
const outcomeKinds: { icon: IconName; tone: Tone; title: string; note: string }[] = [
  { icon: "merge", tone: "violet", title: "合并请求：导航分区", note: "等验收" },
  { icon: "image", tone: "teal", title: "改前改后截图", note: "2 张" },
  { icon: "document", tone: "blue", title: "布局说明的修订", note: "1 处" },
  { icon: "star", tone: "violet", title: "evoloop-workflow", note: "技能" },
];

function ChipSample() {
  return <>
    <Row label="状态">
      <Chip tone="running" live>运行中</Chip>
      <Chip tone="waiting">等你</Chip>
      <Chip tone="idle">空闲</Chip>
      <Chip tone="blocked">受阻</Chip>
      <Chip tone="running" icon={<Icon name="progress" strokeWidth={2.4} spin />}>进行中</Chip>
      <Chip tone="teal" icon={<Icon name="shield-check" />}>等你验收</Chip>
    </Row>
    <Row label="身份与类别">
      <Chip tone="ink" icon={<Icon name="circle" />}>业务层</Chip>
      <Chip tone="amber" icon={<Icon name="clock" />}>试行中</Chip>
      <Chip tone="blue" icon={<Icon name="flag" />}>你只看简报和总览就能做完当天的决定，12-07</Chip>
      <Chip tone="idle">未配置</Chip>
    </Row>
    <Row label="职责颜色">
      {roleTones.map(tone => <Chip key={tone} tone={tone}>{tone}</Chip>)}
      <Chip tone="ink">ink · Leader</Chip>
    </Row>
    <Row label="过期（斜纹）">
      <Chip overdue>待回看</Chip>
      <Chip overdue icon={<Icon name="warning" />}>回看日已过 5 天</Chip>
    </Row>
    <Row label="图标块">
      {([36, 32, 28] as const).map(size => <IconTile key={size} size={size} tone="blue" icon={<Icon name="trend" size={size === 28 ? 18 : 20} />} label={`${size} 像素的图标块`} />)}
      {roleTones.map(tone => <IconTile key={tone} tone={tone} icon={<Icon name="document" />} label={`${tone} 色的图标块`} />)}
    </Row>
    <div className="grid gap-4 md:grid-cols-2">
      <Cell caption="待办的每一类各有图标和颜色（“今天”页的等你处理的）">
        <ul className="flex flex-col">
          {todoKinds.map(item => (
            <li key={item.title} className="flex min-h-14 items-center gap-3.5 border-t border-border first:border-t-0">
              <IconTile size={36} tone={item.tone} icon={<Icon name={item.icon} />} />
              <span className="flex min-w-0 flex-col"><span className="truncate">{item.title}</span><span className="text-caption text-muted-foreground">{item.kind}</span></span>
            </li>
          ))}
        </ul>
      </Cell>
      <Cell caption="成果的每一种各有图标（智能体右栏的最近的成果）">
        <ul className="flex flex-col">
          {outcomeKinds.map(item => (
            <li key={item.title} className="flex min-h-11 items-center gap-2.5">
              <IconTile tone={item.tone} icon={<Icon name={item.icon} size={16} />} />
              <span className="min-w-0 truncate">{item.title}</span>
              <span className="ml-auto text-caption text-muted-foreground">{item.note}</span>
            </li>
          ))}
        </ul>
      </Cell>
    </div>
  </>;
}

/** Two readings of the same things, as if the data had been read twice. */
const readings = [
  { context: 62, contextUsed: "12.4", near: 91, quota: 39, tokens: 86, usage: 43, days: [35, 58, 46, 88, 70, 30, 43], states: [4, 1, 4], total: 310, moving: 6, overdue: 7, late: 5,
    byDuty: [86, 64, 52, 40, 30, 18, 12, 8] },
  { context: 78, contextUsed: "15.6", near: 96, quota: 0, tokens: 124, usage: 62, days: [58, 46, 88, 70, 30, 43, 62], states: [5, 0, 4], total: 420, moving: 9, overdue: 5, late: 6,
    byDuty: [124, 70, 81, 46, 30, 35, 22, 12] },
] as const;
const duties: { tone: Tone; label: string }[] = [
  { tone: "blue", label: "功能开发" }, { tone: "violet", label: "文档与架构" }, { tone: "teal", label: "CI/CD 优化" }, { tone: "ink", label: "Leader" },
  { tone: "amber", label: "方案审阅" }, { tone: "green", label: "CI/CD 优化（GPT）" }, { tone: "rose", label: "模拟用户" }, { tone: "orange", label: "方案审阅（GPT）" },
];

/** Quantities. 重新读取 swaps in the other reading, as a page does when its data is read again: every figure moves from its last value to the new one. */
function FigureSample() {
  const [read, setRead] = React.useState(0);
  const [byUsage, setByUsage] = React.useState(false);
  const now = readings[read % readings.length]!;
  const usage = duties.map((duty, index) => ({ ...duty, value: now.byDuty[index] ?? 0 }));
  const most = Math.max(...now.byDuty);
  // The rows a page would sort: by usage, a re-read can change their order. A row that moves keeps its bar where it was.
  const rows = byUsage ? [...usage.slice(0, 4)].sort((a, b) => a.value - b.value) : usage.slice(0, 4);
  return <>
    <Row label="数据更新">
      <Button size="compact" onClick={() => setRead(value => value + 1)}><Icon name="refresh" size={16} />重新读取</Button>
      <span className="text-label text-muted-foreground">第一次出现时从零长出；重新读取时从上次的值过渡到新值，不先归零，300 到 500 毫秒；系统开了“减少动态效果”时直接画到读数</span>
    </Row>
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Cell caption={`圆环：占用。上下文 ${now.contextUsed} 万 / 20 万`} className="items-center">
        <Ring percent={now.context} label={`上下文已用 ${now.context}%`} />
      </Cell>
      <Cell caption="快满时换成等待色" className="items-center">
        <Ring percent={now.near} tone="waiting" label={`上下文已用 ${now.near}%，接近上限`} />
      </Cell>
      <Cell caption="小一号，放进表格或卡片角上。读数落到 0 再回来时，弧从零移过去，不是直接跳到位" className="items-center">
        <Ring percent={now.quota} size={56} tone="teal" label={`今天的额度用了 ${now.quota}%`} />
      </Cell>
      <Cell caption="没有读数：虚线，不画成 0%" className="items-center">
        <Ring percent={null} label="上下文用量还没有读到" />
      </Cell>
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <Cell caption="进度条加七天柱条：用量。今天的柱条亮着">
        <span className="flex items-baseline gap-1"><span className="font-numeric text-title font-semibold leading-(--leading-tight)">{now.tokens}</span><span className="text-label text-text-secondary">万 token</span></span>
        <Meter percent={now.usage} label={`用了今天上限的 ${now.usage}%`} />
        <span className="text-caption text-muted-foreground">上限 200 万，用了 {now.usage}%</span>
        <DayBars values={now.days} max={100} label="最近 7 天的用量，占每日上限的百分比，从旧到新，今天在最右" />
      </Cell>
      <Cell caption="细一号的进度条用在表格行里；没有读数时是虚线框。行换了位置，条不会从零重长">
        <Button size="compact" variant="ghost" className="self-start" aria-pressed={byUsage} onClick={() => setByUsage(value => !value)}>{byUsage ? "按用量从少到多" : "按固定顺序"}（点击换序）</Button>
        {rows.map(item => (
          <span key={item.label} data-row={item.label} className="flex items-center gap-2">
            <span className="w-24 shrink-0 truncate text-label">{item.label}</span>
            <Meter thin className="flex-1" tone={item.tone} percent={most > 0 ? (item.value / most) * 100 : 0} label={`${item.label}今天用了 ${item.value} 万`} />
            <span className="w-8 shrink-0 text-right font-numeric text-figure font-medium">{item.value}</span>
          </span>
        ))}
        <span className="flex items-center gap-2">
          <span className="w-24 shrink-0 truncate text-label text-muted-foreground">新来的职责</span>
          <Meter thin className="flex-1" percent={null} label="新来的职责今天的用量还没有读到" />
          <span className="w-8 shrink-0 text-right text-label text-muted-foreground">—</span>
        </span>
      </Cell>
      <Cell caption="堆叠条：多个对象合在一起，下面带图例">
        <StackedBar legend label="9 个智能体的状态"
          segments={[{ value: now.states[0], tone: "running", label: "运行中" }, { value: now.states[1], tone: "waiting", label: "等你" }, { value: now.states[2], tone: "idle", label: "空闲" }]} />
      </Cell>
      <Cell caption="堆叠条：今天的用量按职责分，上限 800 万，没用到的留空">
        <span className="flex items-baseline gap-1"><span className="font-numeric text-title font-semibold leading-(--leading-tight)">{now.total}</span><span className="text-label text-text-secondary">万 token，用了 {Math.round((now.total / 800) * 100)}%</span></span>
        <StackedBar total={800} label="今天的用量按职责分，单位万 token，上限 800 万" segments={usage} />
      </Cell>
      <Cell caption={`一段时间里过期的那一截用斜纹：试行从 11-09 开始，回看日 11-23 已过 ${now.late} 天`}>
        <StackedBar thin label="试行从 11-09 开始，回看日是 11-23，单位天"
          segments={[{ value: 14, tone: "idle", label: "到回看日" }, { value: now.late, tone: "waiting", overdue: true, label: "已过回看日" }]} />
        <span className="flex justify-between font-numeric text-caption text-muted-foreground"><span>11-09 开始</span><span>11-23 回看日</span><span>今天</span></span>
      </Cell>
      <Cell caption="小方格：个数少时一格一个。亮的是在推进的，斜纹的是过期的">
        <span className="flex items-center gap-3.5">
          <IconTile size={36} tone="blue" icon={<Icon name="trend" />} />
          <span className="min-w-0 flex-1">{now.moving} 项任务在推进</span>
          <UnitGrid total={24} filled={now.moving} label={`24 项未关闭任务里 ${now.moving} 项在推进`} />
        </span>
        <span className="flex items-center gap-3.5">
          <IconTile size={36} tone="violet" icon={<Icon name="team" />} />
          <span className="min-w-0 flex-1">{now.overdue} 个职责已过回看日</span>
          <UnitGrid total={9} filled={now.overdue} overdue label={`9 个职责里 ${now.overdue} 个已过回看日`} />
        </span>
      </Cell>
      <Cell caption="读不到的照实画：某一天没有读数是基线上的一段虚线，没读到个数的小方格是虚线框。算不出来的数（比如 0 除以 0）同样按没有读数画，不画成 0，也不画成满" className="md:col-span-2">
        <DayBars values={[35, 58, null, 88, Number.NaN, 30, 43]} max={100} label="最近 7 天的用量，占每日上限的百分比，从旧到新，其中两天没有读数" />
        <span className="flex items-center gap-3.5">
          <span className="min-w-0 flex-1 text-text-secondary">在推进的任务数还没有读到</span>
          <UnitGrid total={24} filled={null} label="24 项未关闭任务，在推进的个数还没有读到" />
        </span>
        <span className="text-text-secondary">堆叠条里有一段没有读数：其余的段后面留一个虚线缺口，不让它们看起来就是全部；每一段都没有读数时整条是虚线</span>
        <StackedBar legend label="今天的用量按职责分，单位万 token"
          segments={[{ value: 86, tone: "blue", label: "功能开发" }, { value: null, tone: "violet", label: "文档与架构" }, { value: 52, tone: "teal", label: "CI/CD 优化" }]} />
        <StackedBar label="今天的用量按职责分，单位万 token"
          segments={[{ value: null, tone: "blue", label: "功能开发" }, { value: Number.NaN, tone: "violet", label: "文档与架构" }]} />
      </Cell>
    </div>
  </>;
}

const taskSteps = [{ label: "承接", note: "已接受" }, { label: "进行", note: "现在" }, { label: "交付", note: "还没有" }, { label: "验收", note: "等交付" }];
const milestoneMarks = [
  { at: 4, label: "12-02", current: true }, { at: 9, label: "12-07" }, { at: 11, label: "12-09", tone: "waiting" as const, flagged: "没人在推" },
  { at: 16, label: "12-14" }, { at: 18, label: "12-16" },
];

const milestoneWaypoints = [
  { label: "实例换到新版本", note: "12-03 · 已达成", tone: "idle" as const, filled: true, description: "任务全部关闭" },
  { label: "第一批任务做完", note: "12-04 · 等你回看", tone: "waiting" as const, description: "还有任务没关" },
  { label: "每天出一份编制评估", note: "12-04 · 等你回看", tone: "waiting" as const, filled: true, description: "任务全部关闭" },
  { label: "两个职责的试行", note: "12-10 · 在做", tone: "running" as const, description: "还有任务没关" },
  { label: "只看工作台就读懂项目", note: "12-10 · 在做", tone: "running" as const, description: "还有任务没关" },
];

function ProgressSample() {
  const dev = sampleAgent("agent-dev-1")!;
  const leader = sampleAgent("agent-leader")!;
  return <>
    <div className="grid gap-4 md:grid-cols-2">
      <Cell caption="步骤条：承接、进行、交付、验收。正在进行的一步有一圈淡光">
        <Steps steps={taskSteps} current={1} />
      </Cell>
      <Cell caption="紧凑款，用在右栏的卡片里">
        <Steps compact steps={taskSteps} current={1} />
      </Cell>
      <Cell caption="四步都已完成">
        <Steps steps={taskSteps.map(step => ({ label: step.label }))} current={4} tone="idle" />
      </Cell>
      <Cell caption="还没有开始：照实画成空的">
        <Steps steps={taskSteps.map(step => ({ label: step.label }))} current={-1} />
      </Cell>
    </div>
    <Cell caption="横向时间线：菱形是今天，发光的是当前的里程碑，琥珀色的空心圆是没人在推的">
      <div className="overflow-x-auto"><div className="min-w-[560px] pb-1 pt-2">
        <TimeAxis start={0} end={18} today={0} marks={milestoneMarks} label="时间线：今天 11-28，五个里程碑分别在 12-02、12-07、12-09、12-14、12-16 到期，当前是 12-02" />
      </div></div>
    </Cell>
    <Cell caption="路径：等距的节点，各说各的状态；实心是名下任务全部关闭，同一天的两个并排不叠；放不下时横向滚动">
      <Waypoints label="五个里程碑按到期日排开，实心表示名下任务全部关闭" points={milestoneWaypoints} />
    </Cell>
    <div className="grid gap-4 md:grid-cols-2">
      <Cell caption="窄屏款：只留首尾和当前的日期">
        <TimeAxis compact start={0} end={18} today={0} label="时间线：今天到 12-16，五个里程碑，当前是 12-02"
          marks={milestoneMarks.map((mark, index) => ({ ...mark, hideLabel: !mark.current && index !== milestoneMarks.length - 1 }))} />
        <TimeAxis compact start={Number.NaN} end={18} today={0} marks={milestoneMarks} label="里程碑时间线" />
        <span className="text-caption text-muted-foreground">下面一条是时间范围没有读到：画成虚线，不摆任何日期</span>
      </Cell>
      <Cell caption="纵向时间线：谁做了什么。正在进行的一步是转动的标记">
        <Timeline label="进展" items={[
          { avatar: <Avatar agent={leader} size={24} />, title: <><b>Leader</b> 把这项任务交给功能开发</>, meta: "今天 09:12" },
          { avatar: <Avatar agent={dev} size={24} />, title: <><b>功能开发</b> 接受了，读了设计说明和导航表</>, meta: "今天 09:20" },
          { current: true, tone: "blue", title: "正在改导航表", meta: "现在" },
        ]} />
      </Cell>
    </div>
  </>;
}

const presenceWords: Record<AgentPresence, string> = { running: "运行中", waiting: "等你", idle: "空闲", stopped: "停住了" };
// The duties the drawing shows, each with the figure dutyGlyph reads from its title; two duties of one kind share the figure and differ in colour.
const businessAgents: { id: string; name: string; presence: AgentPresence }[] = [
  { id: "agent-dev-1", name: "功能开发", presence: "running" }, { id: "agent-dev-2", name: "功能开发（Codex）", presence: "idle" },
  { id: "agent-arch-1", name: "文档与架构", presence: "running" }, { id: "agent-user-1", name: "模拟用户", presence: "idle" },
  { id: "agent-review-1", name: "方案审阅", presence: "waiting" }, { id: "agent-review-2", name: "方案审阅（GPT）", presence: "idle" },
  { id: "agent-ci-1", name: "CI/CD 优化", presence: "running" }, { id: "agent-ci-2", name: "CI/CD 优化（GPT）", presence: "idle" },
];

/** Identity on an avatar: the duty in the ground colour, the kind of work in the figure, the layer in the shape, the state in the dot. */
function IdentitySample() {
  return <>
    <div className="grid gap-4 md:grid-cols-2">
      <Cell caption="系统层是方形：Leader 用正文色、画旗子；没配置的位置画虚线圆，不造头像">
        <ul className="flex flex-col gap-1 rounded-lg bg-sunken p-2">
          <li className="flex h-10 items-center gap-2.5 px-2.5"><AgentAvatar glyph="leader" tone="ink" shape="square" presence="running" size={28} /><span>Leader</span></li>
          <li className="flex h-10 items-center gap-2.5 px-2.5 text-text-secondary"><AvatarPlaceholder size={28} label="复盘，未配置" glyph="replay" /><span>复盘</span><span className="ml-auto text-caption text-muted-foreground">未配置</span></li>
          <li className="flex h-10 items-center gap-2.5 px-2.5 text-text-secondary"><AvatarPlaceholder size={28} label="需求，在工作台外" glyph="message" /><span>需求</span><span className="ml-auto text-caption text-muted-foreground">在工作台外</span></li>
        </ul>
      </Cell>
      <Cell caption="业务层是圆形：一个职责一种颜色，图形说它做哪类事，右下角的点是状态">
        <ul className="grid gap-1 rounded-lg bg-sunken p-2 sm:grid-cols-2">
          {businessAgents.map((agent, index) => (
            <li key={agent.id} className="flex h-10 items-center gap-2.5 px-2.5" data-sample-duty={agent.name}>
              <AgentAvatar glyph={dutyGlyph({ title: agent.name })} tone={roleToneAt(index)} presence={agent.presence} size={28} />
              <span className="min-w-0 truncate">{agent.name}</span>
            </li>
          ))}
        </ul>
      </Cell>
    </div>
    <Row label="状态点">
      {(["running", "waiting", "idle"] as const).map(presence => (
        <span key={presence} className="inline-flex items-center gap-2 text-label text-text-secondary">
          <AgentAvatar glyph="code" tone="blue" presence={presence} ground="panel" size={36} label="功能开发" />{presenceWords[presence]}
        </span>
      ))}
      <span className="text-label text-muted-foreground">三种都是圆点，只靠颜色分</span>
      <span className="inline-flex items-center gap-1.5 text-label text-text-secondary"><StatusDot tone="running" live />单独的圆点，运行中会呼吸</span>
      <span className="inline-flex items-center gap-1.5 text-label text-text-secondary"><StatusDot tone="waiting" />等你</span>
      <span className="inline-flex items-center gap-1.5 text-label text-text-secondary"><StatusDot tone="blocked" />受阻</span>
      <span className="inline-flex items-center gap-1.5 text-label text-text-secondary"><StatusDot tone="idle" />空闲</span>
    </Row>
    <Row label="尺寸">
      {[18, 24, 28, 36, 40, 56].map(size => <AgentAvatar key={size} glyph="document" tone="violet" presence={size >= 24 && size <= 36 ? "running" : undefined} ground="panel" size={size} label={`文档与架构，${size} 像素`} />)}
      {[24, 28, 36].map(size => <AgentAvatar key={size} glyph="leader" tone="ink" shape="square" ground="panel" size={size} label={`Leader，${size} 像素`} />)}
      <span className="text-label text-muted-foreground">18 像素时去掉图形里的细节：文档不画字行，放大镜不画勾</span>
    </Row>
    <Row label="空位置与人">
      <AvatarPlaceholder size={36} label="复盘，未配置" glyph="replay" />
      <AvatarPlaceholder size={36} label="需求，在工作台外" glyph="message" />
      <AvatarPlaceholder size={28} label="还没有人承接" glyph="person" />
      <AvatarPlaceholder size={28} label="验收，没有指定" glyph="shield-check" />
      <AgentAvatar size={28} label="职责没有读到" />
      <span className="inline-flex items-center gap-2 text-label text-text-secondary"><PersonAvatar name="zhang" self size={34} />使用者自己写“你”</span>
      <span className="inline-flex items-center gap-2 text-label text-text-secondary"><PersonAvatar name="lin" size={28} />别人写名字的第一个字</span>
    </Row>
  </>;
}

export default function UiSamplesPage() {
  // Starts in the theme the page already has (the app's own preference), so opening the samples does not flash to the other one.
  const [theme, setTheme] = React.useState<Theme>(() => typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const [selected, setSelected] = React.useState(sampleTasks[0].id);

  React.useEffect(() => {
    // The sample's own switch wins while the page is open; leaving applies the formal preference again (shared/theme.ts).
    const release = claimThemeForSample();
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;   // native controls and scrollbars follow the sample's switch too
    return release;
  }, [theme]);

  return (
    <TooltipProvider delayDuration={300}>
      <div data-ui="" className="min-h-screen bg-sunken font-sans text-small leading-(--leading-body) text-foreground">
        <header className="sticky top-0 z-10 flex items-center gap-3 bg-sunken/90 px-4 py-3 backdrop-blur md:px-8">
          <Logo size={32} />
          <div className="flex min-w-0 flex-col">
            <span className="text-small font-semibold">组件样例</span>
            <span className="truncate text-caption text-muted-foreground">@evoloop/ui · 假数据 · 不连接任何项目</span>
          </div>
          <Tabs value={theme} onValueChange={value => setTheme(value as Theme)} className="ml-auto">
            <TabsList aria-label="配色">
              <TabsTrigger value="light">浅色</TabsTrigger>
              <TabsTrigger value="dark">深色</TabsTrigger>
            </TabsList>
          </Tabs>
          <Button asChild variant="ghost" size="compact"><a href="/">返回工作台</a></Button>
        </header>

        <main className="mx-auto flex max-w-[1080px] flex-col gap-4 px-4 pb-16 pt-2 md:px-8">
          <Section title="按钮与输入" note="主按钮（实底：浅色墨绿、深色蓝）每屏最多一个，次要按钮是描边；按钮是 10px 圆角，文字链接、可选中的行和页签不是按钮">
            <Row label="按钮">
              <Button variant="primary">通过验收</Button>
              <Button>退回返工</Button>
              <Button variant="ghost">稍后</Button>
              <Button variant="danger">撤回交付</Button>
              <Button disabled>不可用</Button>
            </Row>
            <Row label="紧凑与图标">
              <Button size="compact" variant="primary"><Plus aria-hidden="true" />新建任务</Button>
              <Button size="compact">表格视图</Button>
              <IconButton label="设置" icon={<Settings aria-hidden="true" />} />
              <IconButton label="通知" icon={<Bell aria-hidden="true" />} compact />
              <Tooltip>
                <TooltipTrigger asChild><IconButton label="复制链接" icon={<Copy aria-hidden="true" />} /></TooltipTrigger>
                <TooltipContent>复制链接</TooltipContent>
              </Tooltip>
            </Row>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="任务名称" hint="写成一件可验收的事，例如“右栏信息核对”。">{props => <Input placeholder="任务名称" {...props} />}</Field>
              <Field label="完成条件" error="还没写完成条件：写清做到什么程度算完。">{props => <Input defaultValue="" placeholder="完成条件" {...props} />}</Field>
              <Field label="你用过之后的结论" hint="会记为一条使用记录，智能体返工时会读到。" className="md:col-span-2">{props => <Textarea placeholder="说说实际用起来怎样" {...props} />}</Field>
            </div>
            <ChoiceSample />
          </Section>

          <Section title="状态" note="颜色加图标加文字，不靠颜色单独表达">
            <Row label="状态标签">{tones.map(item => <StatusTag key={item.label} {...item} />)}</Row>
            <Row label="计数">
              <Badge>8</Badge><Badge>12</Badge>
              <span className="inline-flex items-center gap-1.5 text-label text-text-secondary">待我处理 <CountDot count={5} /></span>
              <span className="inline-flex items-center gap-1.5 text-label text-text-secondary">数目无法判断时 <CountDot count={null} /></span>
              <RefreshingIndicator />
            </Row>
            <div className="grid gap-3 md:grid-cols-3">
              <Notice title="对账规则有新版">任务固定在第 1 版，当前是第 2 版。</Notice>
              <Notice tone="waiting" title="等你回答" action={<Button size="compact">去回答</Button>}>需求在等你决定排序方式。</Notice>
              <Notice tone="error" title="发送失败">消息没有送达，草稿还在输入框里。</Notice>
            </div>
          </Section>

          <Section title="图标" note="设计图上的那一套：1.7px 线条，有的带同色淡填充；设计图上没有的图标仍用图标库">
            <IconSample />
          </Section>

          <Section title="标签与图标块" note="颜色只给信息：身份、状态和类别；过期用斜纹，不只靠颜色">
            <ChipSample />
          </Section>

          <Section title="数量" note="占用用圆环，用量用进度条和七天柱条，多个对象合在一起用堆叠条，个数少时用小方格；每个图形对应一个真实读数">
            <FigureSample />
          </Section>

          <Section title="进度与时间" note="进度用步骤条，时间用时间线；发光只给“现在”">
            <ProgressSample />
          </Section>

          <Section title="空、加载、失败与未知" note="四种情况分开说，每种都写原因和下一步">
            <div className="grid gap-3 md:grid-cols-2">
              <EmptyState title="这一轮还没有任务" reason="需求总图已经写好，但还没有拆出任务。" action={<Button size="compact" variant="primary">从总图拆任务</Button>} />
              <div className="border-t border-border px-0 py-4"><LoadingState /></div>
              <ErrorState title="任务列表没有读到" happened="协调服务没有响应。" previousContentKept next="稍后会自动重读，也可以现在重试。" diagnostics="GET /api/projects/…/tasks → 503" action={<Button size="compact">重试</Button>} />
              <UnknownState title="交付结果未知" lastKnown="11:20 已提交交付第 1 版" reason="这台机器离线，无法确认是否已送达" owner="项目负责人" howToCheck="机器上线后按原操作查回，不会重新提交" />
            </div>
          </Section>

          <Section title="列表、折叠与页签" note="选中的行用中性底加粗字区分，不做成卡片">
            <div className="grid gap-4 md:grid-cols-[300px_minmax(0,1fr)]">
              <div className="flex flex-col gap-0.5 rounded-lg bg-sunken p-2">
                {sampleTasks.map(task => {
                  const owner = sampleAgent(task.ownerId);
                  return (
                    <ListRow
                      key={task.id}
                      selected={task.id === selected}
                      onSelect={() => setSelected(task.id)}
                      leading={owner ? <Avatar agent={owner} size={28} /> : undefined}
                      title={task.title}
                      meta={`优先级${task.priority} · ${task.due}`}
                      trailing={<StatusTag tone={task.tone} label={task.state} />}
                    />
                  );
                })}
              </div>
              <div className="flex flex-col gap-4">
                <Tabs defaultValue="info">
                  <TabsList aria-label="右栏页签">
                    <TabsTrigger value="info">任务信息</TabsTrigger>
                    <TabsTrigger value="doc">对账规则</TabsTrigger>
                  </TabsList>
                  <TabsContent value="info" className="pt-3 text-text-secondary">承接智能体、状态与对账阶段、关联文档、交付与使用。</TabsContent>
                  <TabsContent value="doc" className="pt-3 text-text-secondary">文档速览：所看版本与当前版的关系写在顶部。</TabsContent>
                </Tabs>
                <CollapsibleRow summary="执行了 5 个指令、读了 3 个文件，1 次失败">
                  <div className="flex flex-col gap-1.5 rounded-md bg-muted px-3.5 py-2.5 text-label text-text-secondary">
                    <span>读取 adapter.ts</span><span>运行 npm test -- timeline</span><span className="text-destructive">运行类型检查 · 失败</span>
                  </div>
                </CollapsibleRow>
                <div className="flex flex-wrap items-center gap-2">
                  <HoverCard>
                    <HoverCardTrigger asChild><a href="/ui" className="text-primary underline-offset-4 hover:underline">对账规则</a></HoverCardTrigger>
                    <HoverCardContent>
                      <p className="m-0 font-semibold">对账规则</p>
                      <p className="m-0 mt-1 text-label text-text-secondary">文档 · 第 2 版 · Leader 今天 14:51 修改 · 3 个任务在引用</p>
                    </HoverCardContent>
                  </HoverCard>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><IconButton label="更多操作" icon={<MoreHorizontal aria-hidden="true" />} compact /></DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuLabel>右栏信息核对</DropdownMenuLabel>
                      <DropdownMenuItem><Pencil aria-hidden="true" />改完成条件</DropdownMenuItem>
                      <DropdownMenuItem><Copy aria-hidden="true" />复制链接</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem danger><Trash2 aria-hidden="true" />取消任务</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Dialog>
                    <DialogTrigger asChild><Button size="compact" variant="danger">取消任务</Button></DialogTrigger>
                    <DialogContent>
                      <DialogTitle>取消“右栏信息核对”？</DialogTitle>
                      <DialogDescription>功能开发会停止这项任务，已交付的内容保留为历史。取消后可以重新打开。</DialogDescription>
                      <DialogFooter>
                        <DialogClose asChild><Button>先不取消</Button></DialogClose>
                        <DialogClose asChild><Button variant="danger">取消任务</Button></DialogClose>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                  <Sheet>
                    <SheetTrigger asChild><Button size="compact">底部速览</Button></SheetTrigger>
                    <SheetContent side="bottom" aria-describedby={undefined}>
                      <SheetTitle>对账规则</SheetTitle>
                      <SheetDescription>任务固定第 1 版 · 当前第 2 版</SheetDescription>
                      <p className="m-0 text-body leading-(--leading-reading)">一、每项工作写清下一责任。二、运行结束不等于已验收。</p>
                    </SheetContent>
                  </Sheet>
                  <Sheet>
                    <SheetTrigger asChild><Button size="compact">右侧抽屉</Button></SheetTrigger>
                    <SheetContent side="right">
                      <SheetTitle>任务信息</SheetTitle>
                      <SheetDescription>窄屏时右栏以抽屉打开，Esc 关闭并回到触发位置。</SheetDescription>
                    </SheetContent>
                  </Sheet>
                </div>
              </div>
            </div>
          </Section>

          <Section title="对话流与输入框" note="在输入框里打 / 或 @ 试试；运行中发送会排队">
            <ConversationSample />
          </Section>

          <Section title="右栏" note="页面把当前对象的信息放进右栏；在中间点到的对象以页签叠放在旁边，最多 5 个；可以拖宽、收起">
            <PanelSample />
          </Section>
          <Section title="头像与标志" note="底色是职责色，图形说职责做哪类事；形状分系统层和业务层；右下角的圆点是状态，只靠颜色分；空位置是虚线圆；使用者写“你”">
            <IdentitySample />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {sampleAgents.map(agent => (
                <div key={agent.id} className="flex flex-col items-center gap-2 border-t border-border px-0 py-4">
                  <Avatar agent={agent} size={56} />
                  <span className="font-medium">{agent.name}</span>
                  <span className="flex items-center gap-1.5"><Avatar agent={agent} size={28} /><Avatar agent={agent} size={18} /></span>
                  <StatusTag tone={agent.tone} label={agent.state} />
                </div>
              ))}
            </div>
            <Row label="账号与标志">
              <PersonAvatar name={samplePerson.name} />
              <span className="flex flex-col"><span className="font-medium">{samplePerson.name}</span><span className="text-caption text-muted-foreground">{samplePerson.role}</span></span>
              <Logo size={48} label="evoLoop" />
              <Logo size={34} />
              <Logo size={24} />
              <Logo size={16} />
            </Row>
            <Row label="待我处理">
              <div className="flex w-full max-w-[420px] flex-col gap-0.5">
                {sampleInbox.map(item => {
                  const from = sampleAgent(item.fromId);
                  return <ListRow key={item.id} leading={from ? <Avatar agent={from} size={28} /> : undefined} title={item.title} meta={`${item.kind} · ${from?.name ?? "未知"}`} trailing={item.when} />;
                })}
              </div>
            </Row>
          </Section>
        </main>
      </div>
    </TooltipProvider>
  );
}
