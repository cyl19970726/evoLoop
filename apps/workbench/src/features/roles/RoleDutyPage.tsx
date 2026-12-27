// 一项职责 (docs/frontend/pages/team.md; design canvas 职责 boards): one duty per page, answering three questions in order.
// 谁确认的 — the steps the text went through and the decision that put it in force; 有没有生效 — which agent works by which
// version; 一直生效吗 — the last work each agent did with it; then what was done under the duty, the text itself (read, YAML,
// against the last version) and the records kept for a review. A revision waiting for a decision is the first block, the only
// thing on the page in the accent colour. The right column (RoleTrialRail) holds the trial and its review.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Copy, Download, Eye, Pencil, Plus } from "lucide-react";
import { mayAccessSession } from "@evoloop/contracts";
import type { RoleRecord, RoleRevision, RoleTrialReview } from "@evoloop/contracts/roles";
import type { RoleStanding } from "@evoloop/contracts/role-skills";
import {
  AgentAvatar, Badge, Button, Chip, Icon, IconTile, LoadingState, Meter, Notice, Segmented, SegmentedItem, StackedBar, StatusDot, Steps, Textarea,
  Waypoints, cardSurface, cn,
} from "@evoloop/ui";
import { ActionForm, type MutationContext } from "../../shared/ActionForm";
import { CommandFrame } from "../../shared/command/CommandForm";
import { commandDrafts, draftKeyFor } from "../../shared/command/drafts";
import { useCommand } from "../../shared/command/useCommand";
import { actorText } from "../../shared/actorPresentation";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { api } from "../../shared/api";
import { trialElapsed, trialSpan, trialStanding, trialStandingText, useDuties, type Duties } from "../../shared/duties";
import { failureOf } from "../../shared/errorPresentation";
import { useProjectQuery } from "../../shared/query";
import { readerName } from "../../shared/readerNames";
import { roleClient } from "../../shared/roleClient";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { FactList, mutedText } from "../../shared/ui/PageParts";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { SectionBoundary } from "../../shared/ui/SectionBoundary";
import { TrialBar } from "../../shared/ui/TrialBar";
import { href } from "../../shared/ui/shared";
import { hereOrigin } from "../../shared/returnLink";
import { nameText, type NameRead } from "../../shared/workPresentation";
import { AllocationBacklinks } from "../discussions";
import { sessionHref, useCurrentSessionDirectory } from "../sessions";
import { RoleHistory } from "./RoleRecords";
import { RolePresence } from "./RolePresence";
import { RoleRuntime } from "./RoleRuntime";
import { SourceRef } from "./SourceRef";
import { bindForm, decideForm, handoffForm, retireForm, reviewForm, type RoleForm } from "./roleForms";
import { alternativeKindText, evidenceKindText, reviewDecisionText, roleActions, roleClassText, roleGroups, roleStateText } from "./rolePresentation";
import {
  confirmation, decisionText, evidenceFigures, excerpt, fieldLabels, headSentence, headTiles, inForce, decisionNote, monthDay, noVisibleSessions, reviewDatePassed, type PendingChoice, previousInForce, reasonWords, revisionKinds,
  sessionLines, stripDuties, textChanges, versionTrack, workText, workingFields, type FieldChange, type InForce, type PendingText, type SessionLine, type Tile,
} from "./roleStanding";
import { parseRoleYaml, roleYaml, type AppliedSettings, type ParsedRevision } from "./roleYaml";

/** What a button elsewhere on the page (the right column) asks this page to open. */
export type DutyAction = "review" | "revise" | null;

const roleLink = (projectId: string, roleId: string) => `${href(projectId, "roles")}?role=${encodeURIComponent(roleId)}`;

/** A standing answer the page can draw: an older service answers this address with something else, which is said as not read. */
const readable = (value: RoleStanding | undefined): value is RoleStanding =>
  !!value && typeof value === "object" && Array.isArray(value.sessions) && !!value.evidence && typeof value.evidence === "object";

/** Anything done under the duty in the window: a duty never accepted has nothing to show in 效果 unless work was done anyway. */
const worked = (standing: RoleStanding) => !!standing.evidence.firstTask || standing.evidence.deliveries.count > 0
  || [standing.evidence.tasks, standing.evidence.runs].some(counts => Object.values(counts).some(count => count > 0));

/** The reads the page is built from: the live standing, every revision and every trial review. */
function useDutyReads(projectId: string, role: RoleRecord, refresh: number) {
  const client = roleClient("", projectId);
  const key = [role.id, role.version, refresh] as const;
  const standing = useProjectQuery(projectId, ["role-standing", ...key], () => client.standing(role.id, 7), { retry: false, keepPrevious: true });
  const revisions = useProjectQuery(projectId, ["role-revisions", ...key], () => client.revisions(role.id), { retry: false, keepPrevious: true });
  const reviews = useProjectQuery(projectId, ["role-reviews", ...key], () => client.reviews(role.id), { retry: false, keepPrevious: true });
  return { standing, revisions, reviews };
}

export function RoleDutyPage({ context, role, roles, refresh, checking, action, onAction, roleTitle }: {
  context: MutationContext; role: RoleRecord; roles: readonly RoleRecord[]; refresh: number; checking: boolean; roleTitle(id: string): string | undefined;
  action: DutyAction; onAction(action: DutyAction): void;
}) {
  const { projectId } = context;
  const me = context.principal.actorId;
  const name = (actorId: string) => actorText(actorId, me);
  const duties = useDuties(projectId);
  const reads = useDutyReads(projectId, role, refresh);
  const data = reads.standing.data;
  const restricted = !mayAccessSession(context.principal, projectId) || !!context.principal.sessionIds?.length;
  const standing: RoleStanding | null = readable(data) && data.roleId === role.id
    ? { ...data, sessionScope: data.sessionScope ?? (restricted ? "restricted" : "project") } : null;
  const directory = useCurrentSessionDirectory("", projectId, !!standing?.sessions.length);
  const settingsRead = useProjectQuery(projectId, ["role-settings", refresh], () => roleClient("", projectId).settings(), { retry: false, keepPrevious: true });
  const settings: AppliedSettings = settingsRead.data?.items?.find(item => item.roleId === role.id) ?? null;
  const revisions = useMemo(() => Array.isArray(reads.revisions.data) ? [...reads.revisions.data].sort((a, b) => a.version - b.version) : [], [reads.revisions.data]);
  const reviews = useMemo(() => Array.isArray(reads.reviews.data) ? reads.reviews.data : [], [reads.reviews.data]);
  const kinds = useMemo(() => revisionKinds(revisions, reviews), [revisions, reviews]);
  const [now] = useState(() => Date.now());
  // What is in force: from the live standing, or worked out from the versions and reviews when that read is missing.
  const force = useMemo(() => inForce(role, revisions, kinds, reviews, standing), [role, revisions, kinds, reviews, standing]);
  const agentsByKey = new Map(directory.data?.items.map(agent => [agent.key, agent]));
  const unreadName: NameRead = directory.isPending ? { state: "reading" }
    : directory.isError || directory.data?.page.nextCursor ? { state: "failed" } : { state: "missing" };
  const lines = sessionLines((standing?.sessions ?? []).map(session => {
    const agent = agentsByKey.get(`owned:${session.sessionId}`);
    const name = agent ? agentDisplayName(agent) : readerName(session.name ?? "") || nameText("智能体", unreadName);
    return { ...session, name };
  }), force.version);
  const tiles = headTiles(role, force, standing, lines, name, now);
  const sentence = headSentence(role, force, standing, lines, name, now);
  const effectiveRevision = revisions.find(revision => revision.id === force.revisionId) ?? null;
  const pendingRevision = revisions.find(revision => revision.id === force.pending?.revisionId) ?? null;
  const settled = !reads.revisions.isLoading && !reads.reviews.isLoading && !reads.standing.isLoading;
  // Versions that could not be read are not versions that do not exist: nothing is then worked out from an empty list.
  const unread = !reads.revisions.isLoading && !Array.isArray(reads.revisions.data);
  // Without the review records a version that made a duty last, or gave it longer, cannot be told from a filing change.
  const unreviewed = !reads.reviews.isLoading && !Array.isArray(reads.reviews.data);
  const blind = (unread || unreviewed) && !standing;
  const textRef = useRef<HTMLElement>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  // A revision left half-written is what the person comes back to.
  const [textTab, setTextTab] = useState<"read" | "yaml" | "diff">(() => commandDrafts.get(yamlDraftKey(context, role.id)) ? "yaml" : "read");
  useEffect(() => {
    if (action === "revise") { setTextTab("yaml"); requestAnimationFrame(() => textRef.current?.scrollIntoView({ block: "start" })); }
    if (action === "review") requestAnimationFrame(() => reviewRef.current?.scrollIntoView({ block: "center" }));
  }, [action]);
  const failed = reads.standing.error ?? reads.revisions.error ?? reads.reviews.error;
  const look = duties.lookOf(role.id);
  const stateTone = role.state === "active" ? "running" : role.state === "trial" ? "running" : role.state === "candidate" || role.state === "deferred" ? "waiting" : "idle";

  return <article id={`role-${role.id}`} tabIndex={-1} aria-label={`职责 ${readerName(role.proposal.title)}`} data-duty-page="" className="flex min-w-0 scroll-mt-20 flex-col gap-5 outline-none">
    <div className="flex flex-wrap items-center justify-between gap-2 text-small">
      <a href={href(projectId, "team")} className="flex w-fit items-center gap-1 text-primary hover:underline"><ChevronLeft size={14} aria-hidden="true" />团队</a>
      <span className={mutedText} role="status">{checking || reads.standing.isFetching ? "正在核对…" : standing ? `读于 ${new Date(reads.standing.dataUpdatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}</span>
    </div>
    <DutyStrip projectId={projectId} roles={roles} selectedId={role.id} duties={duties} now={now} />
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3" data-role-facts="">
        <IconTile icon={<Icon name={look.glyph} size={20} />} tone={look.tone ?? "idle"} size={36} />
        <h1 className="text-title font-semibold text-foreground" tabIndex={-1}>{readerName(role.proposal.title)}</h1>
        <Badge>{roleClassText(role.proposal)}</Badge>
        <span className="inline-flex items-center gap-1.5 text-small text-foreground" data-role-state={role.state}><StatusDot tone={stateTone} />{roleStateText[role.state]}</span>
        <span className={mutedText}>{[!blind && force.version !== null ? role.state === "retired" ? `最后生效的是第 ${force.version} 版` : `第 ${force.version} 版生效` : force.pending ? "" : `第 ${role.version} 版`,
          force.pending ? `第 ${force.pending.version} 版${force.pending.state === "deferred" ? "暂缓" : "等人定"}` : ""].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="max-w-[60rem] text-body text-foreground" data-duty-sentence="">{!settled ? "正在读取这项职责现在的情况…"
        : blind ? "这次没读到这项职责的记录，谁确认的、哪一版在生效看不出来。" : sentence}</p>
    </header>
    {failed && <Notice tone="error" title={reads.standing.error && !reads.revisions.error && !reads.reviews.error
      ? "各智能体收到的版本和最近的工作没有读到；谁确认的按各版记录写" : "职责的各版或回看记录没有读到"}>{failureOf(failed).text}{unread && force.pending ? "有一版在等人决定，读到各版才能决定。" : ""}<ErrorDetails failure={failureOf(failed)} /></Notice>}
    {force.pending && pendingRevision && <PendingDecision context={context} role={role} info={force.pending} pending={pendingRevision}
      before={effectiveRevision} name={name} now={now} onShowAll={() => { setTextTab("diff"); textRef.current?.scrollIntoView({ block: "start" }); }} />}
    {!blind && <div className="grid gap-3 compact:grid-cols-2 wide:grid-cols-4" data-duty-tiles="">
      {tiles.map(tile => <HeadTile key={tile.label} tile={tile} avatars={tile.label === "有没有生效" ? lines : null} look={look} />)}
    </div>}
    {reads.revisions.isLoading || reads.reviews.isLoading ? <LoadingState lines={4} label="正在读取职责的各版" /> : unread ? null : <>
      <ConfirmBlock context={context} role={role} revisions={revisions} kinds={kinds} unreviewed={unreviewed} force={force} name={name} now={now}
        reviewRef={reviewRef} reviewOpen={action === "review"} onAction={onAction} />
      <TookBlock revisions={revisions} kinds={kinds} unreviewed={unreviewed} force={force} standing={standing} lines={lines} look={look} now={now}
        agentHref={sessionId => sessionHref(projectId, `owned:${sessionId}`, hereOrigin(me))} />
      {standing && (standing.effective || worked(standing)) && <EffectBlock projectId={projectId} standing={standing} onReview={() => onAction("review")} live={roleActions(role.state).review} />}
      <TextBlock ref={textRef} context={context} role={role} settings={settings} revisions={revisions} kinds={kinds} force={force} tab={textTab} onTab={setTextTab}
        reviseOpen={action === "revise"} onAction={onAction} />
    </>}
    <RecordsBlock context={context} role={role} refresh={refresh} revisions={revisions} force={blind ? { ...force, revisionId: null, version: null } : force} standing={standing} roleTitle={roleTitle} />
  </article>;
}

// ---------------------------------------------------------------------------------------------------------------

/** Every duty of the project as a pill, this one chosen; past eight only the ones with something to look at. */
function DutyStrip({ projectId, roles, selectedId, duties, now }: { projectId: string; roles: readonly RoleRecord[]; selectedId: string; duties: Duties; now: number }) {
  // The same order as the list and the directory: business duties, then system duties, then the ones not in force.
  const ordered = roleGroups(roles).flatMap(group => group.items);
  const attention = (role: RoleRecord) => role.state === "candidate" || role.state === "deferred" || trialStanding(role, now) === "due";
  const { shown, more } = stripDuties(ordered, attention, selectedId);
  return <nav aria-label="职责目录" className="flex flex-wrap items-center gap-2" data-duty-strip="">
    {shown.map(role => {
      const chosen = role.id === selectedId;
      const look = duties.lookOf(role.id);
      const standing = trialStanding(role, now);
      return <a key={role.id} href={roleLink(projectId, role.id)} aria-current={chosen ? "page" : undefined}
        className={cn("flex h-10 max-w-[16rem] items-center gap-2 rounded-full border px-1.5 pr-3 text-small outline-none focus-visible:shadow-[var(--focus-ring)]",
          chosen ? "border-primary bg-selected font-semibold text-foreground" : "border-border bg-raised text-text-secondary hover:bg-selected")}>
        <IconTile icon={<Icon name={look.glyph} size={14} />} tone={look.tone ?? "idle"} size={28} />
        <span className="truncate">{readerName(role.proposal.title)}</span>
        {standing === "due" ? <Chip overdue data-role-trial="due">{trialStandingText.due}</Chip>
          : role.state === "candidate" || role.state === "deferred" ? <Chip tone="waiting" data-role-trial="other">{roleStateText[role.state]}</Chip>
            : <span data-role-trial={standing} className="inline-flex"><StatusDot tone={standing === "active" || standing === "trial" ? "running" : "idle"} label={standing === "other" ? roleStateText[role.state] : trialStandingText[standing]} /></span>}
      </a>;
    })}
    {more > 0 && <a href={`${href(projectId, "roles")}?all=1`} className="flex h-10 items-center rounded-full border border-border px-3 text-small text-text-secondary hover:bg-selected">还有 {more} 项</a>}
    <a href={`${href(projectId, "roles")}?propose=1`} className="flex h-10 items-center gap-1 rounded-full border border-dashed border-line-strong px-3 text-small text-text-secondary hover:bg-selected">
      <Plus size={14} aria-hidden="true" />提一项新职责</a>
  </nav>;
}

function HeadTile({ tile, avatars, look }: { tile: Tile; avatars: readonly SessionLine[] | null; look: ReturnType<Duties["lookOf"]> }) {
  return <div className={cn(cardSurface, "flex min-w-0 flex-col gap-2 p-4")} data-tile={tile.label}>
    <span className={mutedText}>{tile.label}</span>
    <span className="flex min-w-0 items-baseline gap-1.5">
      <b className={cn("font-numeric text-figure font-semibold", tile.tone === "blocked" ? "text-destructive" : tile.tone === "waiting" ? "text-warning" : "text-foreground")}>{tile.figure}</b>
      {tile.unit && <span className="text-small text-foreground">{tile.unit}</span>}
    </span>
    {avatars && avatars.length > 0 && <span className="flex -space-x-1.5" aria-hidden="true">{avatars.slice(0, 6).map(line =>
      <AgentAvatar key={line.sessionId} glyph={look.glyph} tone={look.tone} shape={look.shape} size={24} label={line.name ?? "智能体"} />)}</span>}
    <span className="text-caption text-text-secondary">{tile.note}</span>
  </div>;
}

function Block({ tag, title, aside, children, id, className }: { tag?: string; title: string; aside?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return <section id={id} aria-label={title} className={cn(cardSurface, "flex min-w-0 flex-col gap-4 p-5", className)}>
    <div className="flex flex-wrap items-center gap-3">
      {tag && <Chip tone="blue">{tag}</Chip>}
      <h2 className="text-heading font-semibold text-foreground">{title}</h2>
      {aside && <span className={cn(mutedText, "ml-auto")}>{aside}</span>}
    </div>
    {children}
  </section>;
}

function Disclosure({ summary, aside, children, open }: { summary: ReactNode; aside?: ReactNode; children: ReactNode; open?: boolean }) {
  return <details open={open} className="group border-t border-border first:border-t-0">
    <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-3 py-2 text-small">
      <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
      <span className="w-40 shrink-0 font-semibold text-foreground">{summary}</span>
      {aside && <span className="min-w-0 truncate text-text-secondary">{aside}</span>}
    </summary>
    <div className="flex min-w-0 flex-col gap-3 pb-4 pl-7">{children}</div>
  </details>;
}

// ---------------------------------------------------------------------------------------------------------------
// 等你定

function PendingDecision({ context, role, info, pending, before, name, now, onShowAll }: {
  context: MutationContext; role: RoleRecord; info: PendingText; pending: RoleRevision; before: RoleRevision | null;
  name(actorId: string): string; now: number; onShowAll(): void;
}) {
  const changes = before ? textChanges(before.proposal, pending.proposal) : [];
  const [picked, setDecision] = useState<PendingChoice>("accept-trial");
  const [reason, setReason] = useState("");
  const [unreasoned, setUnreasoned] = useState(false);
  const passed = reviewDatePassed(role.reviewAtUtc, now);
  // Past the date nothing is chosen for the person: putting it off would close the way to send it again (decisionNote).
  const decision = passed && picked === "accept-trial" ? null : picked;
  const missing = unreasoned && !reason.trim();
  const command = useCommand(context, { roleVersion: role.version }, { onStale: context.onChanged, onApplied: () => setReason("") });
  const label = decision === "accept-trial" ? "接受这一版" : decision === "defer" ? "暂缓" : decision === "reject" ? "不采纳" : "决定这一版";
  const waited = Math.max(0, Math.floor((now - Date.parse(info.proposedAtUtc)) / 3_600_000));
  return <section aria-label="等你定的修订" data-pending-revision="" className="flex flex-col gap-3 rounded-lg border border-accent-strong bg-accent p-5">
    <div className="flex flex-wrap items-center gap-3">
      <Chip tone="amber">{info.state === "deferred" ? "暂缓中" : "等你定"}</Chip>
      <h2 className="text-heading font-semibold text-foreground">第 {info.version} 版：{name(info.proposedBy)}{before ? "提的修订" : "提出的新职责"}</h2>
      <span className="ml-auto text-caption font-semibold text-warning">{waited < 1 ? "刚提" : waited < 48 ? `已等 ${waited} 小时` : `已等 ${Math.floor(waited / 24)} 天`}</span>
    </div>
    <div className={cn(cardSurface, "flex flex-col gap-1 p-4")}>
      <span className="text-small font-semibold text-foreground">{name(info.proposedBy)} {before ? "提修订" : "提出"} <span className={cn(mutedText, "font-normal")}>{new Date(info.proposedAtUtc).toLocaleString("zh-CN", { hour12: false })}</span></span>
      <p className="m-0 whitespace-pre-wrap break-words text-small text-foreground">“{info.reason ? reasonWords(info.reason) : "没有写修订理由"}”</p>
      {info.deferred && <p className={cn(mutedText, "m-0")}>{name(info.deferred.actorId)} 暂缓：“{info.deferred.reason}”</p>}
    </div>
    <div className="flex flex-wrap gap-1.5" data-pending-changes="">
      {changes.filter(change => workingFields.has(change.key)).map(change => <Chip key={change.key} tone="amber">{change.label} · 改</Chip>)}
      {changes.filter(change => !workingFields.has(change.key)).length > 0 && <Chip tone="ink">另有 {changes.filter(change => !workingFields.has(change.key)).length} 项试行约定改了</Chip>}
      {!before && <Chip tone="ink">第一次提出：接受后开始试行，回看日 {monthDay(pending.proposal.reviewAtUtc)}</Chip>}
      {before && !changes.length && <Chip tone="ink">内容和生效版一样</Chip>}
    </div>
    <CommandFrame context={context} command={command} label="决定这一版修订" submitLabel={label} dirty={!!reason.trim()} permission="management" decision
      surface="plain" unready={!decision} onKeep={() => command.rebase()} onRefill={() => { command.rebase(); setReason(""); }} onSubmit={() => {
        if (!decision) return;
        if (!reason.trim()) { setUnreasoned(true); return; }
        void command.submit(seen => ({ type: "role.decide", roleId: role.id, expectedVersion: Number((seen as { roleVersion: number }).roleVersion), decision, reason: reason.trim() }));
      }} actions={<Button size="compact" variant="ghost" type="button" onClick={onShowAll}><Eye size={14} aria-hidden="true" />看全部改动</Button>}>
      <Segmented role="radiogroup" aria-label="决定">
        {([["accept-trial", "接受"], ["defer", "暂缓"], ["reject", "不采纳"]] as const).map(([value, text]) =>
          <SegmentedItem key={value} selected={decision === value} role="radio" aria-checked={decision === value} disabled={passed && value === "accept-trial"}
            onClick={() => setDecision(value)}>{text}</SegmentedItem>)}
      </Segmented>
      <label className="flex flex-col gap-1 text-small text-foreground">你的理由（会写进这一版）
        <Textarea rows={2} value={reason} placeholder="例如：同意，先试两周" aria-invalid={missing || undefined} onChange={event => setReason(event.target.value)} /></label>
      {missing && <p role="alert" className="m-0 text-small text-destructive">先写理由。</p>}
      <p className={cn(mutedText, "m-0")}>{decisionNote(decision, { revised: !!before, deferred: info.state === "deferred", reviewAtUtc: role.reviewAtUtc }, now)}</p>
    </CommandFrame>
  </section>;
}

// ---------------------------------------------------------------------------------------------------------------
// 确认

function ConfirmBlock({ context, role, revisions, kinds, unreviewed, force, name, now, reviewRef, reviewOpen, onAction }: {
  context: MutationContext; role: RoleRecord; revisions: RoleRevision[]; kinds: ReturnType<typeof revisionKinds>; unreviewed: boolean; force: InForce;
  name(actorId: string): string; now: number; reviewRef: React.RefObject<HTMLDivElement | null>; reviewOpen: boolean; onAction(action: DutyAction): void;
}) {
  const flow = confirmation(role, revisions, kinds, force, name, now);
  const decision = force.decision;
  const actions = roleActions(role.state);
  const p = role.proposal;
  const roleContext = { ...context, draftScope: `role:${role.id}`, draftBaseline: String(role.version) };
  return <Block tag="确认" title="这份职责书怎么定下来的" aside={unreviewed ? "" : flow.outline}>
    {unreviewed ? <p className="m-0 text-small text-text-secondary">回看记录这次没读到，走到哪一步先不写。</p> : <Steps steps={flow.steps} current={flow.current} />}
    {unreviewed && !force.live ? null : decision ? <div className={cn(cardSurface, "flex gap-3 p-4")} data-confirm-decision="">
      <Icon name="check" size={18} className="mt-0.5 shrink-0 text-primary" />
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-small font-semibold text-foreground">{name(decision.actorId)} {decisionText[decision.decision]}
          <span className={cn(mutedText, "ml-2 font-normal")}>{new Date(decision.atUtc).toLocaleString("zh-CN", { hour12: false })} · 第 {decision.version} 版</span></span>
        <p className="m-0 whitespace-pre-wrap break-words text-small text-foreground">“{decision.reason}”</p>
        {decision.actorId !== context.principal.actorId && <p className={cn(mutedText, "m-0")}>不是你本人点的；回看或修订都可以在这里做。</p>}
      </div>
    </div> : <p className="m-0 text-small text-text-secondary">还没有人接受这项职责；接受之前，职责书不会发给任何智能体。</p>}
    <div className="flex flex-wrap items-center gap-2">
      {actions.review && <Button size="compact" variant={reviewOpen ? "primary" : "secondary"} onClick={() => onAction(reviewOpen ? null : "review")} aria-expanded={reviewOpen}>
        <Icon name="check" size={14} />记下回看</Button>}
      {(role.state === "trial" || role.state === "active" || role.state === "candidate") && <Button size="compact" variant="secondary" onClick={() => onAction("revise")}><Pencil size={14} aria-hidden="true" />提修订</Button>}
      <span className={mutedText}>回看要写效果、成本和比试行前好在哪；修订提交后要有人接受才生效。</span>
    </div>
    {reviewOpen && actions.review && <div ref={reviewRef} className="rounded-lg border border-border bg-raised px-4 py-3" data-review-form="">
      <ActionForm context={roleContext} embedded initiallyOpen requiredPermissions={["management"]} decision {...reviewForm(role)} />
    </div>}
    {(role.state === "candidate" || role.state === "deferred") && !force.pending && <div className="rounded-lg border border-border bg-raised px-4 py-3">
      <ActionForm context={roleContext} embedded requiredPermissions={["management"]} decision {...decideForm(role)} />
    </div>}
    <Disclosure summary="当初为什么要这项职责" aside={<span className="inline-flex flex-wrap gap-1.5">{[...new Set(p.evidence.map(item => item.kind))].map(kind => {
      const count = p.evidence.filter(item => item.kind === kind).length;
      return <Chip key={kind} tone={kind === "effect" ? "sky" : kind === "cost" ? "violet" : "amber"}>{evidenceKindText(kind)}{count > 1 ? ` ×${count}` : ""}</Chip>;
    })}
      <span>{p.alternatives.length} 种别的办法都比过</span></span>}>
      <FactList rows={[["为什么要独立", p.independentResponsibility]]} />
      <ul className="m-0 flex list-none flex-col gap-3 p-0">{p.evidence.map((item, index) => <li key={index} className="flex min-w-0 flex-col gap-0.5">
        <span className="text-small font-medium text-foreground">{evidenceKindText(item.kind)}</span>
        <span className="whitespace-pre-wrap break-words text-small text-text-secondary">{item.observation}</span>
        <span className={mutedText}>来源 <SourceRef projectId={context.projectId} sourceRef={item.sourceRef} /> · 观察于 {monthDay(item.observedAtUtc)}</span>
      </li>)}</ul>
      <FactList columns rows={p.alternatives.map(item => [alternativeKindText(item.kind), `${item.assessment}；估计成本 ${item.estimatedCost}`] as [string, string])} />
    </Disclosure>
  </Block>;
}

// ---------------------------------------------------------------------------------------------------------------
// 生效

function TookBlock({ revisions, kinds, unreviewed, force, standing, lines, look, now, agentHref }: {
  revisions: RoleRevision[]; kinds: ReturnType<typeof revisionKinds>; unreviewed: boolean; force: InForce; standing: RoleStanding | null; lines: SessionLine[];
  look: ReturnType<Duties["lookOf"]>; now: number;
  /** An agent's own page; its row is the way there. */
  agentHref(sessionId: string): string;
}) {
  const track = versionTrack(revisions, kinds, force);
  const [expanded, setExpanded] = useState(false);
  const exceptions = lines.filter(line => line.standing !== "current");
  const current = lines.filter(line => line.standing === "current");
  const fold = current.length > 3 && lines.length > 5;
  const visible = fold && !expanded ? exceptions : lines;
  const closed = sessionLines(standing?.closedSessions ?? [], force.version);
  const hasMinor = track.points.some(point => point.minor);
  return <Block tag="生效" title="现在谁按哪一版在做" aside="职责书不在智能体的系统提示词里，是送到它对话里的一条消息">
    {unreviewed ? <p className="m-0 text-small text-text-secondary">回看记录这次没读到，各版是哪一类先不写。</p> : <>
    <Waypoints label="职责的各版" minPointWidth="5.5rem" points={track.points.map(point => ({ label: point.label, note: point.note, tone: point.tone, filled: point.filled,
      description: point.minor ? "只是一条记录，内容和上一版一样" : undefined }))} />
    <p className={cn(mutedText, "m-0")}>{[track.hidden ? `更早的 ${track.hidden} 版收在“历次修订”` : "", hasMinor ? "灰色空心的是绑定、交接这类记录：内容和上一版一样" : "",
      force.pending ? `待定的第 ${force.pending.version} 版不会发给任何智能体，直到有人接受` : "",
      !force.live && force.version !== null ? `第 ${force.version} 版生效是按各版记录推出的` : ""].filter(Boolean).join("；") || "每一版都写了是什么。"}</p>
    </>}
    {!standing ? <div className="rounded-lg border border-dashed border-line-strong p-4 text-small text-text-secondary" data-sessions-unread="">
      <b className="text-foreground">各智能体收到哪一版，这次没读到</b>
      <p className="m-0 mt-1">读不到不等于没有送到；稍后重新读取，或在“可以查的 → 运行时与 skill”里看职责说明送达情况。</p>
    </div> : lines.length === 0 ? <div className="rounded-lg border border-dashed border-line-strong p-4 text-small text-text-secondary" data-no-sessions="">
      <b className="text-foreground">{standing.sessionScope === "restricted" ? noVisibleSessions : "当前还没有智能体担这项职责"}</b>
      {standing.sessionScope !== "restricted" && <p className="m-0 mt-1">{force.version !== null ? `建好会话并绑定后，它会先收到“职责说明 · 第 ${force.version} 版”。` : "接受之后才能绑定智能体。"}</p>}
    </div> : <div className="flex flex-col" role="table" aria-label="每个智能体收到的版本" data-session-lines="">
      <div role="row" className="hidden grid-cols-[minmax(0,1.4fr)_7rem_8rem_minmax(0,1.6fr)] gap-3 pb-2 text-caption text-muted-foreground compact:grid">
        <span role="columnheader">智能体</span><span role="columnheader">收到的职责书</span><span role="columnheader">送到它手上</span><span role="columnheader">最近一次带着它干活</span>
      </div>
      {visible.map(line => <SessionDeliveryRow key={line.sessionId} line={line} look={look} now={now} to={agentHref(line.sessionId)} />)}
      {fold && <Button variant="link" size="inline" aria-expanded={expanded} onClick={() => setExpanded(value => !value)} className="flex w-full items-center justify-start gap-1.5 rounded-none border-t border-border py-3 text-left text-small no-underline">
        <ChevronRight size={14} aria-hidden="true" className={expanded ? "rotate-90" : undefined} />
        {expanded ? "收起" : `另外 ${current.length} 个都收到第 ${force.version ?? "—"} 版`}</Button>}
    </div>}
    {closed.length > 0 && <Disclosure summary="已关闭会话的送达记录" aside={`${closed.length} 个`}>
      <div role="table" aria-label="已关闭会话收到的版本">
        {closed.map(line => <SessionDeliveryRow key={line.sessionId} line={line} look={look} now={now} to={agentHref(line.sessionId)} closed />)}
      </div>
    </Disclosure>}
    <p className={cn(mutedText, "m-0")}>之后每次执行和每轮对话，开头只带这一版的读取入口；第一次接手、版本变了或上下文丢了才重读全文。</p>
  </Block>;
}

function SessionDeliveryRow({ line, look, now, to, closed = false }: {
  line: SessionLine; look: ReturnType<Duties["lookOf"]>; now: number; to: string; closed?: boolean;
}) {
  return <div role="row" data-session-line={closed ? "closed" : line.standing}
    className="grid grid-cols-1 gap-x-3 gap-y-1 border-t border-border py-3 compact:grid-cols-[minmax(0,1.4fr)_7rem_8rem_minmax(0,1.6fr)] compact:items-center">
    <span role="cell" className="flex min-w-0">
      <a href={to} data-session-link="" className="group/agent flex min-w-0 items-center gap-2.5 rounded-md text-foreground no-underline outline-none focus-visible:shadow-[var(--focus-ring)]">
        <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} size={28} label={line.name ?? "智能体"} />
        <span className="flex min-w-0 flex-col"><span className="truncate text-small font-semibold group-hover/agent:underline">{line.name ?? "未命名的智能体"}</span>
          <span className={cn("text-caption", closed ? "text-muted-foreground" : line.standing === "current" ? "text-primary" : line.standing === "behind" ? "text-destructive" : "text-warning")}>{closed ? "已关闭" : line.standingText}</span></span>
      </a>
    </span>
    <span role="cell" className="inline-flex items-center gap-1.5 text-small"><StatusDot tone={closed ? "idle" : line.standing === "current" ? "running" : line.standing === "behind" ? "blocked" : "waiting"} />第 {line.deliveredVersion ?? line.currentVersion} 版{line.deliveredVersion === null ? "（未送到）" : ""}</span>
    <span role="cell" className="font-numeric text-small tabular-nums text-text-secondary">{line.deliveredAt ? new Date(line.deliveredAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "—"}</span>
    <span role="cell" className="min-w-0 text-small text-text-secondary">{workText(line, now)}</span>
  </div>;
}

// ---------------------------------------------------------------------------------------------------------------
// 效果

function EffectBlock({ projectId, standing, onReview, live }: { projectId: string; standing: RoleStanding; onReview(): void; live: boolean }) {
  const figures = evidenceFigures(standing);
  const figure = (label: string, value: ReactNode, unit: string, body: ReactNode, wide = false) => <div className={cn(cardSurface, "flex min-w-0 flex-col gap-2 p-4", wide && "compact:col-span-3")} data-effect={label}>
    <span className={mutedText}>{label}</span>
    <span className="flex items-baseline gap-1"><b className="font-numeric text-figure font-semibold text-foreground">{value}</b><span className="text-small text-foreground">{unit}</span></span>
    {body}
  </div>;
  const { tasks, runs, deliveries } = figures;
  return <Block tag="效果" title="在这项职责下做了什么" aside={`回看时的证据 · 近 ${standing.windowDays} 天`}>
    <div className="grid gap-3 compact:grid-cols-3">
      {figure("首项试行任务", figures.firstTask ? (figures.firstTask.done ? "1" : "0") : "—", figures.firstTask ? "/ 1 项完成" : "没有首项任务", <>
        <Meter thin label="首项任务" percent={figures.firstTask ? (figures.firstTask.done ? 100 : 0) : null} tone="running" />
        {figures.firstTask && <span className="text-caption text-text-secondary"><a href={href(projectId, "task", figures.firstTask.id)} className="text-primary hover:underline">{excerpt(figures.firstTask.title, 20)}</a> · {figures.firstTask.stateText}</span>}
      </>)}
      {figure("手上的任务", tasks.doing + tasks.todo, "项", <>
        <StackedBar thin label="手上的任务" segments={[{ value: tasks.doing, tone: "blue", label: "在做" }, { value: tasks.todo, tone: "idle", label: "没开始" }]} />
        <span className="text-caption text-text-secondary">{tasks.doing} 在做 · {tasks.todo} 没开始 · 做完 {tasks.done}</span>
      </>)}
      {figure("执行", runs.total, "次", <StackedBar thin legend label={`近 ${standing.windowDays} 天的执行`} segments={[
        { value: runs.completed, tone: "running", label: "完成" }, { value: runs.interrupted, tone: "waiting", label: "中断" }, { value: runs.failed, tone: "blocked", label: "失败" },
        ...(runs.running ? [{ value: runs.running, tone: "running" as const, label: "在跑" }] : []),
        ...(runs.queued ? [{ value: runs.queued, tone: "idle" as const, label: "排着还没开始" }] : []),
        ...(runs.other ? [{ value: runs.other, tone: "idle" as const, label: "状态不明" }] : [])]} />)}
      {figure("交付", deliveries.count, "份", <>
        <StackedBar thin label="交付" segments={[{ value: deliveries.count - deliveries.reworked, tone: "running", label: "交一次" }, { value: deliveries.reworked, tone: "waiting", label: "返工" }]} />
        <span className="text-caption text-text-secondary">{deliveries.tasks} 项任务 · <span className={deliveries.reworked ? "text-warning" : undefined}>{deliveries.reworked} 项返工</span>（交了不止一次）· {deliveries.used} 份确认被用上</span>
      </>, true)}
    </div>
    {live && <div className="flex flex-wrap items-center gap-2">
      <Button size="compact" variant="secondary" onClick={onReview}><Icon name="check" size={14} />用这些证据记下回看</Button>
      <span className={mutedText}>回看要写效果和成本的来源，可以引用这里的任务、执行和交付。</span>
    </div>}
  </Block>;
}

// ---------------------------------------------------------------------------------------------------------------
// 原文

function TextBlock({ ref, context, role, settings, revisions, kinds, force, tab, onTab, reviseOpen, onAction }: {
  ref: React.RefObject<HTMLElement | null>; context: MutationContext; role: RoleRecord; settings: AppliedSettings; revisions: RoleRevision[]; kinds: ReturnType<typeof revisionKinds>;
  force: InForce; tab: "read" | "yaml" | "diff"; onTab(tab: "read" | "yaml" | "diff"): void; reviseOpen: boolean; onAction(action: DutyAction): void;
}) {
  const shown = revisions.find(revision => revision.id === force.revisionId) ?? revisions.at(-1) ?? null;
  const p = shown?.proposal ?? role.proposal;
  const yaml = shown ? roleYaml(role, shown, `${p.title} · 第 ${shown.version} 版 · 读于 ${new Date().toLocaleString("zh-CN", { hour12: false })}`, settings) : "";
  const before = shown ? previousInForce(revisions, kinds, shown.id) : null;
  const changes = before && shown ? textChanges(before.proposal, shown.proposal) : [];
  const [copied, setCopied] = useState(false);
  const [kept, setKept] = useState(() => !!commandDrafts.get(yamlDraftKey(context, role.id)));
  const revisable = role.state === "trial" || role.state === "active" || role.state === "candidate";
  const editing = revisable && (reviseOpen || kept);
  const list = (items: readonly string[]) => items.length ? items.join("；") : "未列出";
  return <section ref={ref} aria-label="职责书" className={cn(cardSurface, "flex min-w-0 scroll-mt-20 flex-col gap-4 p-5")} data-duty-text="">
    <div className="flex flex-wrap items-center gap-3">
      <Chip tone="blue">原文</Chip><h2 className="text-heading font-semibold text-foreground">职责书</h2>
      <span className={cn(mutedText, "ml-auto")}>{shown && force.revisionId ? `发给智能体的就是这第 ${shown.version} 版` : "还没有生效的版本；下面是最新提出的一版"}</span>
    </div>
    <Segmented role="tablist" aria-label="职责书的看法">
      {([["read", "读"], ["yaml", "YAML"], ["diff", "和上一版比"]] as const).map(([value, text]) =>
        <SegmentedItem key={value} role="tab" selected={tab === value} aria-selected={tab === value} onClick={() => onTab(value)}>{text}</SegmentedItem>)}
    </Segmented>
    {tab === "read" && <FactList columns rows={[
      ["目标", p.goal], ["负责范围", p.ownerScope], ["什么时候做", list(p.triggers)], ["用到的输入", list(p.inputs)], ["可以改的", list(p.writableAssets)],
      ["做法", p.workflow], ["交付", list(p.deliverables)], ["交接边界", p.handoffBoundary],
    ]} />}
    {tab === "yaml" && <div className="flex flex-col gap-3" data-duty-yaml="">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="compact" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(yaml).then(() => setCopied(true)); }}><Copy size={14} aria-hidden="true" />{copied ? "已复制" : "复制"}</Button>
        <Button size="compact" variant="secondary" onClick={() => download(`${p.title}-v${shown?.version ?? role.version}.role.yml`, yaml)}><Download size={14} aria-hidden="true" />下载 role.yml</Button>
        {revisable &&
          <Button size="compact" variant={editing ? "primary" : "secondary"} onClick={() => { setKept(false); onAction(editing ? null : "revise"); }} aria-expanded={editing}><Pencil size={14} aria-hidden="true" />用 YAML 提修订</Button>}
      </div>
      <p className={cn(mutedText, "m-0")}>只读：导出的是现在生效的这一版，和命令行读写的是同一种职责文件；不含令牌和私有配置。</p>
      {editing ? <YamlRevise context={context} role={role} settings={settings} initial={yaml} base={shown} onDone={() => { setKept(false); onAction(null); }} />
        : <pre className="m-0 max-h-[28rem] overflow-auto rounded-lg border border-border bg-sunken p-4 font-mono text-caption leading-(--leading-body) text-foreground"><code>{yaml}</code></pre>}
    </div>}
    {tab === "diff" && <div className="flex flex-col gap-3" data-duty-diff="">
      {force.pending && force.revisionId && <PendingDiff revisions={revisions} pendingId={force.pending.revisionId} shown={shown} />}
      {!before ? <p className="m-0 text-small text-text-secondary">{shown ? `第 ${shown.version} 版之前没有内容不同的生效版。` : "还没有生效的版本。"}</p>
        : <>
          <p className="m-0 text-small text-foreground">第 {shown!.version} 版和上一次生效的第 {before.version} 版相比：{changes.length ? <b>改了 {changes.length} 处</b> : <b>内容没变</b>}。</p>
          <ChangeList changes={changes} />
        </>}
    </div>}
  </section>;
}

function PendingDiff({ revisions, pendingId, shown }: { revisions: RoleRevision[]; pendingId: string; shown: RoleRevision | null }) {
  const pending = revisions.find(revision => revision.id === pendingId);
  if (!pending || !shown) return null;
  const changes = textChanges(shown.proposal, pending.proposal);
  return <div className="flex flex-col gap-2 rounded-lg border border-accent-strong bg-accent p-4">
    <p className="m-0 text-small font-semibold text-foreground">待定的第 {pending.version} 版和生效的第 {shown.version} 版相比：{changes.length ? `改了 ${changes.length} 处` : "内容没变"}</p>
    <ChangeList changes={changes} />
  </div>;
}

function ChangeList({ changes }: { changes: FieldChange[] }) {
  if (!changes.length) return <div className="flex flex-wrap gap-1.5">{fieldLabels.filter(([key]) => workingFields.has(key)).slice(0, 5).map(([key, label]) => <Chip key={key} tone="ink">{label} 不变</Chip>)}</div>;
  return <ul className="m-0 flex list-none flex-col gap-2 p-0">{changes.map(change => <li key={change.key} className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3">
    <span className="text-small font-semibold text-foreground">{change.label}</span>
    <del className="whitespace-pre-wrap break-words text-small text-destructive">{change.before || "（空）"}</del>
    <ins className="whitespace-pre-wrap break-words text-small text-primary no-underline">{change.after || "（空）"}</ins>
  </li>)}</ul>;
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/yaml" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const yamlDraftKey = (context: MutationContext, roleId: string) => draftKeyFor(context, `role:${roleId}`, "yaml-revise");

/** Paste or edit a Role file, preview what it changes and whether it can be sent, then send it as role.revise. Accepting it is a separate decision. */
function YamlRevise({ context, role, settings, initial, base, onDone }: { context: MutationContext; role: RoleRecord; settings: AppliedSettings; initial: string; base: RoleRevision | null; onDone(): void }) {
  // The text outlives this editor in the page's memory (never in storage): a tab or another duty unmounts it.
  const draftKey = yamlDraftKey(context, role.id);
  const [text, setText] = useState(() => (commandDrafts.get(draftKey)?.values as string | undefined) ?? initial);
  const write = (next: string) => { setText(next); commandDrafts.set(draftKey, { values: next, baseline: String(role.version) }); };
  const drop = () => { commandDrafts.delete(draftKey); setText(initial); };
  const done = () => { commandDrafts.delete(draftKey); onDone(); };
  const [parsed, setParsed] = useState<ParsedRevision | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const command = useCommand(context, { roleVersion: role.version }, { onStale: context.onChanged, onApplied: done });
  const steps = [{ label: "改 YAML", note: "在下面改，或贴进改好的文件" }, { label: "预览", note: "只在本页核对，不写任何东西" },
    { label: "提交修订", note: `记为第 ${role.version + 1} 版（待定，不生效）` }, { label: "有人接受", note: "有决定权的人写理由接受" }, { label: "重发职责书", note: "担着的智能体收到新版" }];
  async function preview() {
    setChecking(true); setProblem(null); setParsed(null);
    try {
      setParsed(await parseRoleYaml(text, role, { nowUtc: new Date().toISOString(), settings, firstTaskOpen: async taskId => {
        try { const detail = await api(context.token).task(context.projectId, taskId); return detail.task.state !== "done" && detail.task.state !== "cancelled"; }
        catch { return null; }
      } }));
    } catch (cause) { setProblem(cause instanceof Error ? cause.message : String(cause)); }
    finally { setChecking(false); }
  }
  const changes = parsed && base ? textChanges(base.proposal, parsed.command.proposal) : [];
  return <div className="flex flex-col gap-4 rounded-lg border border-border p-4" data-yaml-revise="">
    <div className="flex flex-wrap items-center gap-2"><Chip tone="blue">修订</Chip><h3 className="text-label font-semibold text-foreground">用 YAML 提一次修订</h3>
      <span className={cn(mutedText, "ml-auto")}>走的还是“提修订 → 有人接受”，YAML 只是写法</span></div>
    <Steps compact steps={steps} current={parsed?.ready ? 2 : parsed ? 1 : 0} />
    <Textarea aria-label="职责书 YAML" rows={18} value={text} spellCheck={false} className="font-mono text-caption" readOnly={checking}
      onChange={event => { write(event.target.value); setParsed(null); setProblem(null); }} />
    <div className="flex flex-wrap gap-2">
      <Button size="compact" variant="secondary" disabled={checking} onClick={() => void preview()}>{checking ? "正在核对…" : "预览"}</Button>
      <Button size="compact" variant="ghost" disabled={checking} onClick={() => { drop(); setParsed(null); setProblem(null); }}>还原</Button>
      <Button size="compact" variant="ghost" onClick={done}>放弃</Button>
    </div>
    {problem && <Notice tone="error" title="这份 YAML 还不能提交">{problem}</Notice>}
    {parsed && <div className="flex flex-col gap-3" data-yaml-preview="">
      <p className="m-0 text-small font-semibold text-foreground">和现在生效的第 {base?.version ?? "—"} 版相比：{changes.length ? `改了 ${changes.length} 处` : "内容没变"}</p>
      <ChangeList changes={changes} />
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{parsed.checks.map((check, index) => <li key={index} className="flex items-start gap-2 text-small text-foreground">
        <Icon name={check.ok === true ? "check" : "warning"} size={16} className={check.ok === true ? "text-primary" : check.ok === "warn" ? "text-warning" : "text-destructive"} />{check.text}</li>)}</ul>
      <CommandFrame context={context} command={command} label="提交 YAML 修订" submitLabel={`提交为待定的第 ${role.version + 1} 版`} dirty permission="management" decision surface="plain"
        onKeep={() => { command.rebase(); setParsed(null); }} onRefill={() => { command.rebase(); drop(); setParsed(null); }}
        keepNote="保留我的修改：文字不动，要重新预览一次，对一下别人改了什么。"
        paused={!parsed.ready ? "上面还有没过的核对；改好后再预览。" : !changes.length ? "内容和生效版一样，没有可提交的修订。" : undefined}
        onSubmit={() => void command.submit(seen => ({ ...parsed.command, expectedVersion: Number((seen as { roleVersion: number }).roleVersion) }))}>
        <p className={cn(mutedText, "m-0")}>提交后页首出现“等人定”；接受之前，智能体仍按现在的生效版做。</p>
      </CommandFrame>
    </div>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------------------
// 可以查的

function RecordsBlock({ context, role, refresh, revisions, force, standing, roleTitle }: {
  context: MutationContext; role: RoleRecord; refresh: number; revisions: RoleRevision[]; force: InForce; standing: RoleStanding | null; roleTitle(id: string): string | undefined;
}) {
  const actions = roleActions(role.state);
  const roleContext = { ...context, draftScope: `role:${role.id}`, draftBaseline: String(role.version) };
  const forms: Array<{ form: RoleForm; note: string }> = [
    ...actions.handoff ? [{ form: handoffForm(role), note: "任务接收要先走普通任务修订；登记交接不会直接转移任务。" }] : [],
    ...actions.bind ? [{ form: bindForm(role), note: "只能绑定本项目已预留且就绪的受管智能体。" }] : [],
    ...actions.retire ? [{ form: retireForm(role), note: "撤回前核对未完任务、知识与在途智能体。" }] : [],
  ];
  return <Block title="可以查的" aside="平时不看，回看或出事时找得到">
    <div className="flex flex-col">
      <Disclosure summary="运行时与 skill" aside="用哪种运行时、加载哪些 skill"><SectionBoundary label="运行时与 skill"><RoleRuntime context={context} roleId={role.id} /></SectionBoundary></Disclosure>
      <Disclosure summary="承载与业务领域" aside={standing ? `${standing.sessions.length} 个受管智能体担着` : "谁在承载、按业务领域路由到这里的工作"}><SectionBoundary label="承载与业务领域"><RolePresence context={context} role={role} /></SectionBoundary></Disclosure>
      {forms.length > 0 && <Disclosure summary="交接、绑定与撤回" aside={forms.map(item => item.form.title).join("、")}>
        {forms.map(({ form, note }) => <details key={form.title} className="min-w-0 rounded-lg border border-border bg-raised px-4 py-3">
          <summary className="cursor-pointer text-small font-medium text-foreground">{form.title}</summary>
          <p className={cn(mutedText, "mt-2")}>{note}</p>
          <ActionForm context={roleContext} embedded requiredPermissions={[form.permission]} decision={form.decision} title={form.title} fields={form.fields} build={form.build} />
        </details>)}
      </Disclosure>}
      <Disclosure summary="相关的分工讨论" aside="指向这项职责的分工讨论"><SectionBoundary label="相关讨论"><AllocationBacklinks context={context} filter={{ roleId: role.id }} refresh={refresh} /></SectionBoundary></Disclosure>
      <Disclosure summary="历次修订" aside={revisions.length ? `${revisions.length} 版，每版的原文、理由、谁定的` : "每版的原文、理由、谁定的"}><RoleHistory context={roleContext} role={role} roleTitle={roleTitle} /></Disclosure>
      <Disclosure summary="完整标识" aside="职责、各版、首项任务的标识">
        <FullIdentifiers rows={[{ label: "职责", value: role.id }, ...(force.revisionId ? [{ label: `生效的第 ${force.version} 版`, value: force.revisionId }] : []),
          ...(force.pending ? [{ label: `待定的第 ${force.pending.version} 版`, value: force.pending.revisionId }] : []),
          ...(role.proposal.firstTaskId ? [{ label: "首项任务", value: role.proposal.firstTaskId }] : [])]} />
      </Disclosure>
    </div>
  </Block>;
}

// ---------------------------------------------------------------------------------------------------------------
// The right column: the trial and its review.

export function RoleTrialRail({ projectId, role, refresh, onAction }: { projectId: string; role: RoleRecord; refresh: number; onAction(action: DutyAction): void }) {
  const [now] = useState(() => Date.now());
  const reviews = useProjectQuery(projectId, ["role-reviews", role.id, role.version, refresh], () => roleClient("", projectId).reviews(role.id), { retry: false, keepPrevious: true });
  const span = trialSpan(role, now);
  const p = role.proposal;
  const actions = roleActions(role.state);
  const latest: RoleTrialReview | undefined = [...(Array.isArray(reviews.data) ? reviews.data : [])].sort((a, b) => a.createdAtUtc.localeCompare(b.createdAtUtc)).at(-1);
  return <section aria-label="试行与回看" className="flex flex-col gap-4" data-trial-rail="">
    <h2 className="text-label font-semibold text-foreground">试行与回看</h2>
    {role.state === "active" ? <>
      <p className="m-0 flex items-center gap-1.5 text-small text-primary"><Icon name="check" size={16} />{latest ? `${monthDay(latest.createdAtUtc)} 转为持续职责` : "持续职责"}</p>
      {latest && <FactList rows={[["转正时写的效果", latest.effectEvidence], ["回看决定", `${reviewDecisionText(latest.decision)} · ${latest.reason}`]]} />}
      <FactList rows={[["之后", "持续职责不设回看日。要改做法，提修订；修订要有人接受才生效，生效后会重发职责书。"]]} />
      <Button variant="secondary" onClick={() => onAction("revise")}><Pencil size={14} aria-hidden="true" />提修订</Button>
    </> : <>
      {span && <TrialBar span={span} elapsed={span.overdueDays ? null : trialElapsed(role, now)} className="pb-1" />}
      {span && span.overdueDays > 0 && <p className="m-0 flex items-center gap-1.5 text-small font-semibold text-warning" data-role-overdue=""><Icon name="warning" size={16} />回看日已过 {span.overdueDays} 天，还没有回看记录</p>}
      <h3 className="m-0 text-small font-semibold text-foreground">回看那天要对照</h3>
      <FactList rows={[["试行前", p.baseline], ["期望效果", p.expectedEffect], ["成本上限", p.costLimit], ["什么时候提前回看", p.exitCriteria]]} />
      {actions.review && <Button variant="secondary" onClick={() => onAction("review")}><Icon name="check" size={14} />记下回看</Button>}
      <p className={cn(mutedText, "m-0")}>到期不会自动转正；没人回看，团队页会把它列进“出了状况的”。</p>
    </>}
  </section>;
}
