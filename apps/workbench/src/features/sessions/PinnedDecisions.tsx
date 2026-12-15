// An agent's open decision requests in its own conversation (对话与确认 drawing, board ChatAsk): the first is pinned above the composer as
// the same card 今天 shows, and the right rail opens with 等你. A request carries no session yet (the service is to add it), so a request
// belongs to this agent when the identity that asked is the member displayed as this session (its display binding).
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { Icon, cn, toneColor } from "@evoloop/ui";
import type { MutationContext } from "../../shared/command";
import type { InlineDecision } from "../../shared/decisions/DecisionCard";
import { decisionsKey, readDecisions } from "../../shared/decisions/read";
import { decisionRequestAnchor } from "../../shared/decisionRequestLink";
import { useProjectMembers } from "../../shared/projectConfiguration";
import { useProjectQuery } from "../../shared/query";
import { href } from "../../shared/routes";
import { agoText } from "../../shared/shanghaiTime";
import { plainNames } from "../../shared/actorNames";

const DecisionCard = lazy(() => import("../../shared/decisions/DecisionCard").then(module => ({ default: module.DecisionCard })));
const panelCard = "flex min-w-0 flex-col gap-2 rounded-lg border px-4 py-3.5";

export function usePinnedDecisions(context: MutationContext, sessionId: string | null, active: boolean): { pinned: ReactNode; waiting: ReactNode; count: number } {
  const { projectId, principal } = context;
  const members = useProjectMembers(projectId, { enabled: active && !!sessionId });
  const actors = new Set(members.data?.status === "available" ? members.data.items.flatMap(member =>
    member.displayBinding?.kind === "session" && member.displayBinding.id === sessionId ? [member.actorId] : []) : []);
  const decisions = useProjectQuery(projectId, decisionsKey(principal.actorId), () => readDecisions(projectId),
    { enabled: active && !!sessionId && actors.size > 0, retry: false });
  const [answered, setAnswered] = useState<ReadonlyMap<string, { item: InlineDecision; answer: string }>>(new Map());
  const [touched, setTouched] = useState<ReadonlyMap<string, InlineDecision>>(new Map());
  const seen = useRef<Set<string> | null>(null);
  const open = (decisions.data?.items ?? []).filter((item): item is InlineDecision => item.kind === "decision_request" && actors.has(item.proposedBy))
    .sort((a, b) => a.at.localeCompare(b.at));
  if (decisions.data && seen.current === null) seen.current = new Set(open.map(item => item.id));
  const openIds = new Set(open.map(item => item.id));
  const pending = open.filter(item => !answered.has(item.id));
  // The card stays one line after it is answered here (or turns out to be answered elsewhere) until the next request takes its place.
  const settled = [...answered.values()].map(entry => entry.item).concat([...touched.values()].filter(item => !openIds.has(item.id) && !answered.has(item.id)
    && !!decisions.data && !decisions.isFetching)).filter(item => !openIds.has(item.id) || answered.has(item.id));
  const shown = pending[0] ?? settled.at(-1);
  const todayHref = `${href(projectId, "overview")}${shown ? `#${decisionRequestAnchor(shown.id)}` : ""}`;

  const pinned = sessionId && shown ? <div className="flex min-w-0 shrink-0 flex-col gap-1.5 pb-2" data-pinned-decision="">
    <Suspense fallback={<p className="m-0 text-caption text-muted-foreground" role="status">正在打开它问你的事…</p>}>
      <DecisionCard key={shown.id} context={context} item={shown} place="chat" answered={answered.get(shown.id)?.answer}
        elsewhere={!openIds.has(shown.id) && !answered.has(shown.id)} readFailed={decisions.isError} busyReading={decisions.isFetching}
        fresh={!!seen.current && !seen.current.has(shown.id)} todayHref={todayHref} onReread={() => void decisions.refetch()}
        onTouched={() => setTouched(previous => new Map(previous).set(shown.id, shown))}
        onAnswered={answer => setAnswered(previous => new Map(previous).set(shown.id, { item: shown, answer }))} />
    </Suspense>
    {pending.length > 1 && <a className="w-fit rounded-sm text-caption text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" href={todayHref}>它还问了你 {pending.length - 1} 件，在今天页</a>}
  </div> : null;

  const first = pending[0];
  const waiting = sessionId && actors.size > 0 && decisions.data ? <section aria-label="等你" data-waiting-card=""
    className={cn(panelCard, first ? "tone-wash" : "border-border bg-raised")} style={first ? { "--tone": toneColor("waiting") } as React.CSSProperties : undefined}>
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className="grid size-6 place-items-center rounded-md tone-tile" style={{ "--tone": toneColor(first ? "waiting" : "idle") } as React.CSSProperties}><Icon name={first ? "shield" : "check"} size={12} /></span>
      <h3 className="m-0 flex-1 text-small font-semibold text-foreground">等你</h3>
      <span className="text-caption text-muted-foreground">{pending.length ? `${pending.length} 件` : "没有"}</span>
    </div>
    {first ? <>
      <p className="m-0 text-small font-medium text-foreground [overflow-wrap:anywhere]">{plainNames(first.readerBrief?.question ?? first.title)}</p>
      <p className="m-0 text-caption" style={{ color: toneColor("waiting") }}>已等 {agoText(Date.now() - Date.parse(first.at)).replace(/前$/u, "")} · 输入框上面那张卡</p>
    </> : <p className="m-0 text-caption text-text-secondary">{answered.size ? `你刚答了它 ${answered.size} 件` : "它没有要你答的事"}</p>}
  </section> : null;
  return { pinned, waiting, count: pending.length };
}
