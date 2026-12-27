// 新建任务 (docs/frontend/pages/tasks.md 新建任务): what the work is, how it counts as done, who is responsible and which
// stage it belongs to, with an optional agreed time and daily repeat. The same view opens from the task page
// (`/tasks/new`) and from 目标与里程碑 (`/journey?action=propose`). The whole form is the shared command form
// (shared/command: useCommand with CommandFrame): one `task.create`, the receipt saved before it is sent, an unknown
// result checked by its original operation ID, and the chosen stage's version recorded when it was chosen. The
// checklist, the chosen stage and the identifiers sit in the right column.
import React from "react";
import { hasPermission, type Document } from "@evoloop/contracts";
import { ArrowLeft } from "lucide-react";
import { Button, Checkbox, Field, Input, Notice, Select, Textarea, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { dutyChoiceText } from "../../shared/duties";
import type { MutationContext } from "../../shared/ActionForm";
import { acceptanceMemberKind } from "../../shared/memberPresentation";
import { currentPath, navigate, onNavigate } from "../../shared/navigation";
import { MemberChoice } from "../../shared/ui/MemberChoice";
import { useProjectQuery } from "../../shared/query";
import { ContextPanelContent, useContextPanel } from "../../shared/ui/ContextPanel";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { href } from "../../shared/ui/shared";
import { CommandFrame, useCommand } from "../../shared/command";
import { journeyKey, readOwnerRoles, readPublishedDocuments, useGoals, useStages } from "./journeyRead";
import { useStageProjection } from "../stages";
import { draftFieldLabels, draftTouched, emptyTaskDraft, inStage, maxLinkedDocuments, NO_STAGE, stageLabel, taskCreateCommand, taskDraftProblems, taskKinds, zonedInstant, type DraftProblems, type TaskDraft } from "./taskCreate";
import { formatScheduled } from "./taskTimingPresentation";
import { timezoneOptions } from "../../shared/zonedTime";
import { readingWidth } from "../../shared/ui/pageBlocks";

const muted = "text-caption text-muted-foreground";
const section = "flex flex-col gap-4 rounded-xl bg-raised p-4 border border-border compact:p-5";

/** `?stage=` of the current address, when it is this page's. */
function stageFromAddress(pathname: string): string {
  const [path, query = ""] = currentPath().split("?");
  return path === pathname ? new URLSearchParams(query).get("stage") ?? "" : "";
}

/** The task list the person came from (its filters are kept), else the plain list. */
export function taskListHref(projectId: string): string {
  try {
    const saved = sessionStorage.getItem(`evoloop:list:${projectId}`);
    if (saved?.startsWith(`/p/${projectId}/`)) return saved;
  } catch { /* optional return state */ }
  return href(projectId, "work");
}

export function CreateTaskPage({ context, active }: { context: MutationContext; active: boolean }) {
  return <CreateTaskView context={context} active={active} pathname={href(context.projectId, "create-task")}
    back={{ href: taskListHref(context.projectId), label: "返回任务列表" }} />;
}

export function CreateTaskView({ context, active, pathname, back, embedded = false }: {
  context: MutationContext; active: boolean; pathname: string; back: { href: string; label: string };
  /** Inside another page's center (目标与里程碑), which keeps its own padding and rail. */
  embedded?: boolean;
}) {
  const { projectId, principal } = context;
  const canWrite = hasPermission(principal, projectId, "task");
  const canReview = canWrite;
  const panel = useContextPanel();
  const fresh = React.useMemo(() => emptyTaskDraft(), []);
  const [draft, setDraft] = React.useState<TaskDraft>(() => ({ ...fresh, stageId: stageFromAddress(pathname) }));
  const [taskId, setTaskId] = React.useState(() => crypto.randomUUID());
  const [showProblems, setShowProblems] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const touched = draftTouched(draft, fresh);
  // A link here with another stage (目标与里程碑 → 新建任务) chooses that stage while nothing has been typed yet.
  React.useEffect(() => onNavigate(() => {
    if (currentPath().split("?")[0] !== pathname) return;
    const stageId = stageFromAddress(pathname);
    setDraft(current => draftTouched(current, fresh) || !stageId || current.stageId === stageId ? current : { ...current, stageId });
  }), [pathname, fresh]);
  const stagesRead = useStages(projectId);
  const projection = useStageProjection(projectId);
  const goalsRead = useGoals(projectId);
  const rolesRead = useProjectQuery(projectId, ["roles", "task-owner-choices"], () => readOwnerRoles(projectId), { enabled: canWrite && active });
  const documentsRead = useProjectQuery(projectId, [journeyKey, "published-documents"], () => readPublishedDocuments(projectId), { enabled: canWrite && active });
  const stages = (stagesRead.data ?? []).filter(stage => stage.state === "active");
  const chosenStage = stagesRead.data?.find(stage => stage.id === draft.stageId);
  const chosenGoal = chosenStage ? goalsRead.data?.items.find(goal => goal.id === chosenStage.goalId) : undefined;
  const problems = taskDraftProblems(draft, { canReview });
  if (inStage(draft) && stagesRead.data && !chosenStage) problems.stageId = "所选里程碑不在已读的里程碑中；请重新选择。";
  else if (chosenStage && chosenStage.state !== "active") problems.stageId = "所选里程碑已不在推进中，不能再建所属任务。";
  const shown: DraftProblems = showProblems ? problems : {};
  const edit = (patch: Partial<TaskDraft>) => setDraft(current => ({ ...current, ...patch }));
  const roles = rolesRead.data ?? [];
  const ownersReady = rolesRead.isSuccess && roles.length > 0;
  const schedulePreview = (() => {
    if (!draft.executeAt.trim()) return "";
    try { return `约定在 ${formatScheduled(zonedInstant(draft.executeAt, draft.timezone), draft.timezone)}${draft.repeat === "daily" ? "，之后每天同一时刻各生成一项独立的任务" : ""}。`; }
    catch { return ""; }
  })();
  const applied = () => {
    const created = taskId;
    setDraft({ ...fresh, stageId: draft.stageId }); setTaskId(crypto.randomUUID()); setShowProblems(false); setTried(false); command.clear();
    navigate(href(projectId, "task", created));
  };
  // The chosen stage's version and state as read when it was chosen (or first read): a stage that moves after that asks
  // the person to look before the task is created in it. Applied, now or when an unknown result is read back: the
  // draft is done with and the page moves on.
  const stagePart = chosenStage ? `${chosenStage.version}:${chosenStage.state}` : "";
  const partOf = (stageId: string) => { const stage = stagesRead.data?.find(item => item.id === stageId); return stage ? `${stage.version}:${stage.state}` : ""; };
  const command = useCommand(context, { stageId: draft.stageId, stage: stagePart },
    { onStale: context.onChanged, onApplied: () => applied(), partLabels: { stage: "所属里程碑" } });
  const recorded = command.recordedBaseline as { stageId: string; stage: string };
  const chooseStage = (stageId: string) => { edit({ stageId }); command.adopt({ stageId, stage: partOf(stageId) }); };
  React.useEffect(() => {
    // A stage chosen by the address, or read only now, is taken as read.
    if (recorded.stageId !== draft.stageId || !recorded.stage && stagePart) command.adopt({ stageId: draft.stageId, stage: stagePart });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.stageId, stagePart]);
  React.useEffect(() => {
    if (!touched && command.baselineChanged && !command.awaitingReread) command.rebase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched, command.baselineChanged, command.awaitingReread]);
  const [tried, setTried] = React.useState(false);
  const count = Object.keys(problems).length;
  function send() {
    setTried(true);
    if (count) { setShowProblems(true); return; }
    const sent = { draft, taskId };
    void command.submit(() => taskCreateCommand(sent.draft, sent.taskId));
  }
  const clear = () => { setDraft({ ...fresh, stageId: draft.stageId }); setShowProblems(false); setTried(false); };
  const waitOwners = rolesRead.isPending ? "正在读取可用的职责，读完后才能保存。" : rolesRead.error ? "职责没有完整读回，重新读取后才能保存。"
    : !ownersReady ? "项目里还没有可用的职责，暂时不能保存。" : null;
  const field = (key: keyof TaskDraft) => ({ error: shown[key] });
  const form = <CommandFrame context={context} command={command} label="新建任务" submitLabel="保存任务" dirty={touched} onSubmit={send}
    permission="task"
    surface="plain" className="gap-4" paused={waitOwners} onReread={context.onChanged}
    onKeep={() => command.rebase()} onRefill={() => { command.rebase(); clear(); }}
    keepNote="保留我的修改：输入不变，任务建在右栏读回的最新里程碑里；先确认这一里程碑仍在推进、仍适合这项任务。"
    actions={touched && <Button size="compact" variant="ghost" onClick={clear} disabled={command.busy}>清空草稿</Button>}>
    <section aria-label="要做什么" className={section}>
      <h2 className="text-label font-semibold text-foreground">要做什么</h2>
      <Field label="任务名称" {...field("title")}>{control => <Input {...control} value={draft.title} onChange={event => edit({ title: event.target.value })} autoComplete="off" />}</Field>
      <Field label="为什么要做" hint="写明背景、范围和需要读的材料，可以用 Markdown。" {...field("why")}>
        {control => <Textarea {...control} rows={5} value={draft.why} onChange={event => edit({ why: event.target.value })} />}</Field>
      <Field label="期望结果" hint="做完后应得到什么；保存时接在正文末尾。" {...field("outcome")}>
        {control => <Textarea {...control} rows={3} value={draft.outcome} onChange={event => edit({ outcome: event.target.value })} />}</Field>
    </section>
    <section aria-label="怎样算完成" className={section}>
      <h2 className="text-label font-semibold text-foreground">怎样算完成</h2>
      <Field label="怎样独立验收" hint="用 1.、2. 分行写，每条写明验收的人要看哪些证据。" {...field("acceptance")}>
        {control => <Textarea {...control} rows={3} value={draft.acceptance} onChange={event => edit({ acceptance: event.target.value })} />}</Field>
      {draft.closeRule === "use" && <Field label="验收方式">{control => <Select {...control} className="w-full" value={draft.acceptanceMode}
        onChange={event => edit({ acceptanceMode: event.target.value as TaskDraft["acceptanceMode"] })}>
        <option value="independent_agent">独立的智能体验收（默认）</option><option value="human_required">必须由本人验收</option>
      </Select>}</Field>}
      {draft.closeRule === "use" && draft.acceptanceMode === "human_required" && <Field label="本人请求用途"
        hint="征求意见时，在正文开头写“## 请你给意见”，接着分别写“决定：…”和“问题：…”，各段之间留一行。">
        {control => <Select {...control} className="w-full" value={draft.acceptancePurpose ?? ""}
          onChange={event => edit({ acceptancePurpose: event.target.value as NonNullable<TaskDraft["acceptancePurpose"]> })}>
          <option value="">未声明</option><option value="opinion">征求意见</option><option value="acceptance">本人实际验收</option>
        </Select>}
      </Field>}
      {draft.closeRule === "use" && <Field label="完成边界" hint="“交付并被使用”：交付通过检查、被使用后即可关闭。“还要 PR 合并”：交付里写明的 PR 已合并进主干才可关闭，系统读仓库核对，关闭者说“已合并”不算。">{control => <Select {...control} className="w-full" value={draft.completionBoundary ?? "delivered"}
        onChange={event => edit({ completionBoundary: event.target.value as TaskDraft["completionBoundary"] })}>
        <option value="delivered">交付并被使用即可关闭（delivered）</option><option value="merged">交付的 PR 已合并进主干才可关闭（merged）</option>
      </Select>}</Field>}
      {draft.closeRule === "use" && <Field label={inStage(draft) || draft.acceptanceMode === "human_required" ? "实际使用成果的身份" : "实际使用成果的身份（可选）"} {...field("consumer")}
        hint={draft.acceptanceMode === "human_required" ? "选验收的人本人；关闭时要有他对本次交付的使用记录。只列出能写入的人。"
          : "选会实际使用成果的智能体；不选时可以稍后由 Leader 确定独立验收。只列出能写入的智能体。"}>
        {control => <MemberChoice projectId={context.projectId} control={control} value={draft.consumer} onChange={consumer => edit({ consumer })}
          need="write" kind={acceptanceMemberKind(draft.acceptanceMode)} optional={!(inStage(draft) || draft.acceptanceMode === "human_required")} />}</Field>}
    </section>
    <section aria-label="责任与归属" className={section}>
      <h2 className="text-label font-semibold text-foreground">责任与归属</h2>
      <Field label="负责职责" {...field("owner")} hint={rolesRead.isPending ? "正在读取可用的职责…" : undefined}>
        {control => <Select {...control} className="w-full" value={draft.owner} disabled={!ownersReady} onChange={event => edit({ owner: event.target.value })}>
          <option value="">{rolesRead.isPending ? "正在读取…" : "请选择"}</option>
          {roles.map(role => <option key={role.id} value={role.id}>{dutyChoiceText(role)}</option>)}
        </Select>}</Field>
      {rolesRead.error && <Notice tone="error" action={<Button size="compact" onClick={() => void rolesRead.refetch()}>重新读取</Button>}>
        职责没有完整读回：{errorText(rolesRead.error)}。请先重新读取，避免把任务交给错误的职责。</Notice>}
      {rolesRead.isSuccess && !roles.length && <p className="text-small text-text-secondary">项目里还没有在用或试行的职责，暂时不能新建任务。请先在团队里建立职责。</p>}
      <div className="grid grid-cols-1 gap-4 compact:grid-cols-2">
        <Field label="所属里程碑" {...field("stageId")} hint={stagesRead.isPending ? "正在读取推进中的里程碑…" : stagesRead.error ? "里程碑暂不可读取，只能选“不属于里程碑”。" : undefined}>
          {control => <Select {...control} className="w-full" value={draft.stageId} onChange={event => chooseStage(event.target.value)}>
            <option value="">请选择</option>
            {stages.map(stage => <option key={stage.id} value={stage.id}>{stageLabel(stage, projection.data)}</option>)}
            <option value={NO_STAGE}>不属于里程碑</option>
            {inStage(draft) && !stages.some(stage => stage.id === draft.stageId) && <option value={draft.stageId}>{chosenStage ? `${stageLabel(chosenStage, projection.data)}（不在推进中）` : "所选里程碑（未读到）"}</option>}
          </Select>}</Field>
        <Field label={draft.closeRule === "decision" ? "任务类型" : "任务类型（可选）"} {...field("kind")}>{control => <Select {...control} className="w-full" value={draft.kind}
          onChange={event => edit({ kind: event.target.value as TaskDraft["kind"] })}>
          <option value="">未指定</option>{Object.entries(taskKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>}</Field>
      </div>
      <Field label="是否改变使用者看到的页面、组件或交互" {...field("interfaceChoice")}>
        {control => <Select {...control} value={draft.interfaceChoice} onChange={event => edit({ interfaceChoice: event.target.value as TaskDraft["interfaceChoice"] })}>
          <option value="">请选择</option><option value="yes">改变界面</option><option value="no">不改变界面</option>
        </Select>}
      </Field>
      {draft.interfaceChoice === "yes" && <p className={muted}>在关联文档中选择已发布的材料。当前截图放在 current/，目标图放在 target/；目标也可以是 target.html 静态原型。</p>}
      {draft.stageId === NO_STAGE && <Field label="不属于里程碑的理由" hint="写明为什么这项任务不属于任何里程碑，例如日常例行、一次性杂务。" {...field("noStageReason")}>
        {control => <Textarea {...control} rows={2} value={draft.noStageReason} onChange={event => edit({ noStageReason: event.target.value })} />}</Field>}
      {inStage(draft) && <>
        <Field label="来源或反馈证据" hint="属于里程碑的任务要写明为什么现在做。" {...field("evidence")}>
          {control => <Textarea {...control} rows={3} value={draft.evidence} onChange={event => edit({ evidence: event.target.value })} />}</Field>
        <Field label="停止条件" hint="在什么情况下停止或改做别的。" {...field("stopCondition")}>
          {control => <Textarea {...control} rows={2} value={draft.stopCondition} onChange={event => edit({ stopCondition: event.target.value })} />}</Field>
      </>}
    </section>
    <section aria-label="执行时间" className={section}>
      <div className="flex flex-col gap-1"><h2 className="text-label font-semibold text-foreground">执行时间（可选）</h2>
        <p className={muted}>约定时间只记录在任务上；到时谁来执行，仍要在任务里安排承接。</p></div>
      <div className="grid grid-cols-1 gap-4 compact:grid-cols-3">
        <Field label="执行时间" {...field("executeAt")}>{control => <Input {...control} type="datetime-local" step={60} value={draft.executeAt} onChange={event => edit({ executeAt: event.target.value })} />}</Field>
        <Field label="时区" hint="执行时间按这个时区的当地时间填写。" {...field("timezone")}>{control => <Select {...control} className="w-full" value={draft.timezone} onChange={event => edit({ timezone: event.target.value })}>
          {timezoneOptions([draft.timezone]).map(zone => <option key={zone.value} value={zone.value}>{zone.label}</option>)}
        </Select>}</Field>
        <Field label="是否重复" {...field("repeat")}>{control => <Select {...control} className="w-full" value={draft.repeat} onChange={event => edit({ repeat: event.target.value as TaskDraft["repeat"] })}>
          <option value="none">仅本次</option>{canReview && <option value="daily">每天重复</option>}
        </Select>}</Field>
      </div>
      {schedulePreview && <p className="text-small text-text-secondary" data-schedule-preview="">{schedulePreview}</p>}
      <p className={muted}>{canReview
        ? "每日重复要求维护者已为本项目、你的身份和负责职责授予任务时间授权（授权范围见右栏的完整标识）。还没有授权时，可以先建仅本次的任务，授权后在任务里改成每日重复。"
        : "当前身份可以约定一次执行时间；每日重复需由有审阅权限的身份设置。"}</p>
    </section>
    {/* A problem inside 更多设置 opens it, so the field named in the summary is on screen. */}
    <details className={cn(section, "group")} open={moreOpen || !!shown.documentIds} onToggle={event => setMoreOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-label font-semibold text-foreground">更多设置</summary>
      <div className="mt-4 flex flex-col gap-4">
        <DocumentChoices read={documentsRead} chosen={draft.documentIds} error={shown.documentIds} onChange={documentIds => edit({ documentIds })} />
        {!inStage(draft) && <>
          <Field label="来源或反馈证据（可选）">{control => <Textarea {...control} rows={2} value={draft.evidence} onChange={event => edit({ evidence: event.target.value })} />}</Field>
          <Field label="停止条件（可选）">{control => <Textarea {...control} rows={2} value={draft.stopCondition} onChange={event => edit({ stopCondition: event.target.value })} />}</Field>
        </>}
        <Field label="关闭条件" hint={draft.closeRule === "decision" ? "只适用于认知职责的调研任务：必须属于推进中的里程碑，验收身份就是负责职责本身，且需要审阅权限；否则保存会被拒绝。" : undefined}>
          {control => <Select {...control} className="w-full" value={draft.closeRule} onChange={event => edit({ closeRule: event.target.value as TaskDraft["closeRule"] })}>
            <option value="use">需要本次交付的实际使用（默认）</option><option value="decision">只作判断记录，不要求使用</option>
          </Select>}</Field>
      </div>
    </details>
    {tried && count > 0 && <Notice tone="waiting">还有 {count} 处需要补充：{(Object.keys(problems) as (keyof TaskDraft)[]).map(key => draftFieldLabels[key]).join("、")}。说明写在各项下面。</Notice>}
  </CommandFrame>;
  return <div data-ui="" className={cn("flex w-full flex-col gap-5", !embedded && cn(readingWidth, "px-4 py-5 compact:px-8 compact:py-7"))}>
    <header className="flex flex-col gap-2">
      <a href={back.href} className="inline-flex items-center gap-1 self-start text-label font-medium text-primary hover:underline"><ArrowLeft size={15} aria-hidden="true" />{back.label}</a>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 tabIndex={-1} className="text-title font-semibold text-foreground outline-none">新建任务</h1>
        {panel && <Button size="compact" className="desktop:hidden" onClick={() => panel.setOpen(true)}>检查与归属</Button>}
      </div>
      <p className="text-small text-text-secondary">先写清要做什么、怎样算完成、由哪个职责负责。保存只建立任务记录；承接的智能体、计划和依赖在任务里安排。</p>
    </header>
    {canWrite ? form : <Notice tone="waiting" title="当前身份没有写入权限，不能新建任务。" action={<Button asChild size="compact"><a href={back.href}>{back.label}</a></Button>}>
      可以请有写入权限的人或负责的智能体登记这项工作。</Notice>}
    <ContextPanelContent><div data-ui="" role="region" aria-label="新建任务的检查与归属" className="flex flex-col gap-4">
      <PanelBlock title="交办前检查">
        <ol className="flex flex-col gap-2.5">{[["目标具体", "说明要解决的问题和可交付的结果。"], ["结果可核对", "写明独立验收要看的证据。"], ["责任真实", "选项目里实际负责分流或执行的职责。"]]
          .map(([title, text], index) => <li key={title} className="flex gap-2.5">
            <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-field text-caption text-text-secondary">{index + 1}</span>
            <span className="flex flex-col"><span className="text-label font-medium text-foreground">{title}</span><span className={muted}>{text}</span></span>
          </li>)}</ol>
      </PanelBlock>
      <PanelBlock title="所属里程碑">
        {chosenStage ? <div className="flex flex-col gap-1.5">
          <p className="text-label font-medium text-foreground">{chosenStage.deliverable}</p>
          <p className={muted}>学习问题：{chosenStage.learningQuestion}</p>
          <p className={muted}>目标：{chosenGoal?.outcome ?? (goalsRead.isPending ? "正在读取…" : "目标未读到")}</p>
          <p className={muted}>属于里程碑的任务要写明实际使用成果的身份、来源证据和停止条件。</p>
        </div> : <p className={muted}>{inStage(draft) ? "所选里程碑未读到。" : draft.stageId === NO_STAGE ? "不属于任何里程碑。" : "还没有选所属里程碑。"}</p>}
      </PanelBlock>
      <PanelBlock title="保存之后">
        <p className={muted}>任务以“待办”建立，主正文随任务自动生成。之后在任务里设置计划时间、截止、优先级和前置依赖，再确认承接的智能体。</p>
      </PanelBlock>
      <FullIdentifiers rows={[{ label: "新任务", value: taskId }, { label: "每日重复的授权范围", value: `task-timing:${taskId}` },
        { label: "所属里程碑", value: inStage(draft) ? draft.stageId : draft.stageId === NO_STAGE ? "不属于里程碑" : null }, { label: "负责职责", value: draft.owner || null }]} />
    </div></ContextPanelContent>
  </div>;
}

function PanelBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return <section aria-label={title} className="flex flex-col gap-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
    <h2 className="text-label font-semibold text-foreground">{title}</h2>{children}
  </section>;
}

function DocumentChoices({ read, chosen, error, onChange }: {
  read: { data?: { items: Document[]; complete: boolean } | undefined; isPending: boolean; isSuccess: boolean; error: unknown };
  chosen: string[]; error?: string | undefined; onChange(ids: string[]): void;
}) {
  const documents = read.data?.items ?? [];
  return <fieldset className="flex flex-col gap-1.5">
    <legend className="text-label font-semibold text-foreground">关联已发布的文档（可选）</legend>
    {read.isPending && <p className={muted}>正在读取已发布的文档…</p>}
    {!!read.error && <p className={muted}>已发布的文档暂不可读取：{errorText(read.error)}。可以先不关联，保存后在任务里补充。</p>}
    {read.isSuccess && !documents.length && <p className={muted}>{read.data?.complete ? "项目里还没有已发布的文档。" : "已读范围内没有已发布的文档。"}</p>}
    {documents.length > 0 && read.data && !read.data.complete && <p className={muted} data-documents-partial="">文档只读了一部分，下面没有列出的已发布文档可以保存后在任务里补充。</p>}
    {documents.length > 0 && <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-md bg-muted p-2">{documents.map(document => <li key={document.id}>
      <label className="flex items-start gap-2 text-small text-foreground">
        <Checkbox className="mt-0.5" checked={chosen.includes(document.id)}
          onCheckedChange={checked => onChange(checked === true ? [...chosen, document.id] : chosen.filter(id => id !== document.id))} />
        <span className="min-w-0 [overflow-wrap:anywhere]">{document.title}</span>
      </label>
    </li>)}</ul>}
    <p className={cn(muted, error && "text-destructive")}>{error ?? `已选 ${chosen.length} 份，最多 ${maxLinkedDocuments} 份。`}</p>
  </fieldset>;
}
