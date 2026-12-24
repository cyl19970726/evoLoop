/**
 * One Task (canvas boards TaskStates to TaskFields). Where the work has got to is at the head; on the left is what that step asks for, on the
 * right what it is, what was said about it and what happened. Something that is not there takes no room.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@evoloop/ui";
import { acceptanceConditions, pullRequestUrl, taskOpinionPrompt, type TaskDetail } from "@evoloop/contracts";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import { preconditionText } from "@evoloop/contracts/acceptance-convention";
import { ExternalLink } from "lucide-react";
import type { Failure } from "../../shared/bridge";
import { sentPlace } from "../../shared/task-check";
import type { TeamMember } from "../../shared/team";
import { dayOf } from "../../shared/day";
import { ask, useLink, useResource, useSpace, useTaskCheck, useZone } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import { AgentPage } from "./AgentPage";
import { Age, NothingYet } from "./ReadState";
import { refusalWords } from "./agent/words";
import { useHeld } from "./today/held";
import { Asks, useTaskAsks } from "./task/Asks";
import { Before, type Tell } from "./task/Before";
import { Handed } from "./task/Handed";
import { handInOf, observationOf, type Said } from "./task/judge";
import { asksMe, currentDelivery, othersSaw, phaseOf, placesOf, standingOf, stepsOf, unwritten, type Phase } from "./task/model";
import { keptThenSent, readKept, type Kept } from "./task/kept";
import { notReceived, useSettleKept, useStanding } from "./task/send";
import { Opinion } from "./task/Opinion";
import { Records } from "./task/Records";
import { Review } from "./task/Review";
import { OtherPictures, TaskImages } from "./task/Pictures";
import { Acceptance, Story } from "./task/Spec";
import { Track } from "./task/Track";
import { Use } from "./task/Use";

type Back = { name: string; go: () => void };

export function TaskPage({ taskId, back, onOpenAgent }: { taskId: string; /** The page it was opened from. */ back: Back; onOpenAgent: (memberId: string) => void }) {
  const read = useResource("task", taskId);
  useEsc(back.go);
  return (
    <div className="appear @container flex min-h-0 flex-1 flex-col">
      {read.data ? <Loaded detail={read.data} back={back} onOpenAgent={onOpenAgent} age={<Age read={read} />} />
        : <><PageHead back={back} title="任务" /><NothingYet read={read} thing="任务" /></>}
    </div>
  );
}

/** Esc goes back. What is being written, a picture or a list that is open takes it first. */
function useEsc(go: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const at = event.target instanceof HTMLElement ? event.target : null;
      if (at?.closest("input, textarea, [contenteditable=true]")) at.blur();
      else if (document.querySelector("[role=dialog], [role=alertdialog], [role=menu], [aria-haspopup][aria-expanded=true]")) return;
      else go();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);
}

/** A time that is read off the head: it moves by the minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  return now;
}

function Loaded({ detail, back, age, onOpenAgent }: { detail: TaskDetail; back: Back; age: ReactNode; onOpenAgent: (memberId: string) => void }) {
  const space = useSpace(), spaceId = space.id, me = space.actorId, zone = useZone(), now = useNow(), online = useLink().state === "online";
  const { task, proposal } = detail, taskId = task.id;
  const members = useResource("team").data?.members ?? [];
  const stages = useResource("stages").data, goals = useResource("goals").data;
  const standing = standingOf(useResource("goalMap").data, detail);
  const signedIn = useResource("me").data, mayMessage = signedIn?.mayMessage !== false;
  const history = useResource("taskRevisions", taskId), revisions = history.data?.map(item => item.revision) ?? null;
  const assignment = useResource("taskAssignment", taskId).data?.assignment ?? null, pulls = useResource("taskPullRequests", taskId).data;

  /** Who an identity or a role is, as the sidebar calls it. */
  const name = (id: string): string => id === me ? "你" : members.find(member => member.roleId === id || member.sessionIds.includes(id))?.name ?? id.replace(/^(?:role|agent)-/, "");
  const day = (at: string) => dayOf(at, zone) === dayOf(now, zone) ? new Date(at).toLocaleTimeString("zh-CN", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : new Date(at).toLocaleDateString("zh-CN", { timeZone: zone, month: "numeric", day: "numeric" });

  const goal = goals?.items.find(item => item.id === stages?.find(stage => stage.id === proposal?.stageId)?.goalId);
  // ---- Which time it is ----------------------------------------------------------------------------------------------------------------------
  // What the service would turn down gets no buttons; and a Task naming no way of acceptance takes a person's word only with the right to decide.
  const takesMine = !signedIn || signedIn.mayAccept === true && signedIn.identityKind === "human" && (!!proposal?.acceptanceMode || signedIn.mayRelease);
  const real = phaseOf(detail, me, standing), phase: Phase = real === "review" && !takesMine ? "doing" : real;
  const delivery = currentDelivery(detail);
  // The pull request of this hand-in is the one its delivery names; a linked one that it does not name is the Task's, not what was handed in.
  // Its address: as the delivery wrote it, which may be in another repository than the number alone would find; else as the service read it.
  const written = delivery ? pullRequestUrl(delivery.artifactRef) : null;
  const number = delivery ? pullRequestNumberOf(delivery.artifactRef) ?? detail.completion?.pullRequest ?? null : null;
  const linked = (pulls?.items ?? []).map(item => ({ number: item.number, url: item.snapshot?.url ?? null }));
  const handedPull = number === null ? null : { number, url: written && pullRequestNumberOf(written) === number ? written : linked.find(item => item.number === number)?.url ?? null };
  // Before anything is handed in there is only the Task's own, and the head opens that.
  const headPull = delivery ? handedPull : linked.at(-1) ?? null;
  // Declared to be tried only after something has happened: until it is marked done the service turns a word down.
  const precondition = proposal?.acceptancePrecondition && proposal.acceptancePrecondition !== "none" ? proposal.acceptancePrecondition : null;
  const work = useResource("taskWork", taskId).data;
  const waitingFor = precondition && work?.acceptanceConvention?.readiness !== "ready" ? preconditionText[precondition] : null;
  useSettleKept({ taskId, title: task.title, now: [delivery?.id ?? "", detail.revision.id] });
  const asks = useTaskAsks(taskId);
  // While the person is reading or pressing here, what is under their hand stays: the change is offered instead.
  const [held, watch] = useHeld();
  const [shown, setShown] = useState(phase);
  // What was begun on this delivery is finished here, though the first thing said to be wrong has already sent it back. Done is another time.
  const [judged, setJudged] = useState<string | null>(null);
  const staying = shown === "review" && !!delivery && judged === delivery.id && phase !== "done";
  if (shown !== phase && !held && !staying) setShown(phase);
  const waitingToShow = shown !== phase && !staying;

  // ---- Who can be told something ---------------------------------------------------------------------------------------------------------------
  const tellMember = (member: TeamMember | undefined): Tell | null => member?.chat && mayMessage ? { to: member.name, target: member.chat } : null;
  const byRole = (pattern: RegExp) => members.find(member => pattern.test(member.name));

  // The Session the Task was given to, as a row of the team when a resident agent holds it.
  const sessionId = assignment && assignment.state !== "released" && assignment.target.kind === "owned" ? assignment.target.sessionId : null;
  const worker: TeamMember | null = sessionId ? members.find(member => member.sessionId === sessionId)
    ?? { id: `task:${taskId}`, name: task.owner ? name(task.owner) : "智能体", roleId: task.owner, chat: { sessionKey: `owned:${sessionId}` }, sessionId, state: null, sessionIds: [sessionId] } : null;

  // ---- 等你看 ----------------------------------------------------------------------------------------------------------------------------------
  const places = placesOf(detail, me);
  const conditions = acceptanceConditions(detail.revision.acceptance);
  const opinion = proposal?.acceptancePurpose === "opinion" ? taskOpinionPrompt(task.content) : null;
  const asked = places.length ? places : [{ number: 0, how: "看一下交付的东西", expect: null, mine: null, said: null }];
  // What was marked for an earlier delivery or wording of the Task and never handed in counts for nothing: said once, and let go.
  const marks = useTaskCheck({ taskId, deliveryId: delivery?.id ?? "none", taskRevisionId: detail.revision.id });
  const [voided, setVoided] = useState(false);
  useEffect(() => { if (marks.stale) { setVoided(true); marks.dropStale(); } }, [marks]);

  // The delivery the service has taken a "not right" of: who does it again is the lead's to arrange.
  const [returned, setReturned] = useState<string | null>(null);

  // The hand-in: written down with the marks before it goes, and asked about until the service has said.
  const sentMark = marks.marks?.[sentPlace], out = readKept(sentMark && !sentMark.seen ? sentMark.words : undefined);
  const [handing, setHanding] = useState(false), [handTrouble, setHandTrouble] = useState<string | null>(null);
  const [taken, setTaken] = useState<{ delivery: string; said: ReadonlyMap<number, string | null> } | null>(null);
  const settle = (kept: Kept) => {
    if (!delivery) return;
    if (kept.said[0] === "failed") setReturned(delivery.id);
    setTaken({ delivery: delivery.id, said: new Map(handInOf(asked, marks.marks, null).said.map(item => [item.number, item.wrong] as const)) });
    marks.clear();
  };
  useStanding(out && !handing ? out.operationId : null, "command", standing => {
    if (standing.state === "pending" || !out) return;
    if (standing.state === "applied") settle(out);
    else { marks.mark(sentPlace, null); setHandTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived); }
  });
  const submit = async (said: Said[]) => {
    const record = delivery && observationOf(detail, delivery, conditions.length ? places : [], me, said);
    if (!record) return;
    setJudged(delivery.id); setHanding(true); setHandTrouble(null);
    await keptThenSent([record.result, record.reason], kept => marks.mark(sentPlace, { seen: false, words: JSON.stringify(kept) }), async operationId => {
      const answer = await ask("command.run", { spaceId, command: { ...record, operationId } });
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (answer.ok && answer.value.status === "applied") settle({ operationId, said: [record.result, record.reason] });
      else { marks.mark(sentPlace, null); setHandTrouble(refusalWords(answer.ok ? (answer.value as { error: Failure }).error : answer.error)); }
    });
    setHanding(false);
  };
  const others = othersSaw(detail, me).map(item => ({ id: item.id, who: name(item.observer), words: item.reason, good: item.result === "used" }));

  // ---- 做完了 ----------------------------------------------------------------------------------------------------------------------------------
  const records = detail.completion?.liveUse?.records ?? [];
  const useful = (detail.completion?.boundary === "used") && (records.length > 0 || !!detail.completion?.handedOver);
  const asksUse = useful && detail.completion?.liveUse?.plan?.by === me && !records.some(record => record.result === "good" && record.deliveryId === delivery?.id);

  const acceptanceCount = proposal?.acceptanceItems?.length ?? conditions.length;

  const lead: "review" | "use" | "spec" = shown === "review" && delivery && asksMe(detail, me) ? "review" : shown === "done" && useful ? "use" : "spec";
  const rights: Array<[string, string]> = [
    ...shown === "draft" ? [["before", "开工前"] as [string, string]] : [],
    ...lead !== "spec" ? [["spec", "说明"] as [string, string]] : [],
    ...shown !== "draft" && delivery ? [["handed", "交来的"] as [string, string]] : [],
    ...worker ? [["chat", "对话"] as [string, string]] : [],
    ["records", "记录"],
  ];
  const steps = stepsOf(detail, me, name, waitingFor, standing, revisions);
  // Why it is somebody else's turn, where the steps do not say: none of them is being done, or the Task never said what the person is to do.
  const heldBy = standing?.place !== "waiting_other" ? null
    : work?.reader?.kind === "purpose-unspecified" ? `等${standing.waitingOn ?? "负责的人"}写明要你验收还是给意见`
      : standing.waitingOn && !steps.some(step => step.state === "now") ? `等${standing.waitingOn}` : null;

  const [chosen, setChosen] = useState<string | null>(null);
  const right = rights.some(([id]) => id === chosen) ? chosen! : shown === "doing" && worker ? "chat" : rights[0]![0];
  const [leftTab, setLeftTab] = useState("story");

  const liveUse = (result: "good" | "bad", seen: string, operationId: string) => ask("command.run", { spaceId, command: { type: "task.liveUse.record" as const, operationId, taskId,
    deliveryId: delivery?.id ?? "", usedAt: new Date().toISOString(), where: detail.completion?.liveUse?.plan?.where ?? "", seen, result } });

  const column = "min-h-0 flex-1 overflow-y-auto px-5 py-5";
  return (
    <TaskImages taskId={taskId} detail={detail}>
      {/* News goes in the head, which is always there: nothing under the person's hand moves when it arrives. */}
      <PageHead key={taskId} back={back} title={task.title} long
        actions={<>
          {waitingToShow && <span role="status" className="flex items-center gap-2 px-1 text-label">这件任务往下走了{phase === "review" ? "，等你看" : phase === "done" && asksUse ? "，等你真用" : ""}
            <button type="button" onClick={() => setShown(phase)} className="h-7 rounded-md border border-line-strong px-2.5 font-semibold hover:bg-selected">看现在的</button></span>}
          {returned !== null && returned === delivery?.id && <span role="status" className="px-1 text-label text-text-secondary">退回了，等返工</span>}
          {headPull?.url && <button type="button" onClick={() => void ask("external.open", { url: headPull.url! })} className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-label hover:bg-selected">
            <ExternalLink size={14} aria-hidden="true" />打开 PR {headPull.number}</button>}
        </>}>
        {voided && <span role="status" className="text-warning">要看的换过了，之前点的没交，作废了</span>}
        {goal && !voided && <span className="truncate">{goal.outcome}</span>}
        {shown === "cancelled" && <span>已经取消</span>}
        {heldBy && !voided && <span className="flex-none">{heldBy}</span>}
        {age}
      </PageHead>
      <div className="flex-none border-b border-border px-5 py-3"><Track steps={steps} now={now} day={day} /></div>
      <div ref={watch} className="flex min-h-0 flex-1 overflow-hidden @max-[860px]:flex-col @max-[860px]:overflow-y-auto">
        <section aria-label={lead === "review" ? "请你看" : lead === "use" ? "真用下来" : "说明和验收"} className="flex min-w-0 flex-1 flex-col border-r border-border @max-[860px]:flex-none @max-[860px]:border-r-0 @max-[860px]:border-b">
          {lead === "review" ? (
            <div className={`${column} flex flex-col`}>
              {opinion ? <Opinion key={delivery!.id} taskId={taskId} deliveryId={delivery!.id} question={opinion} online={online} waitingFor={waitingFor} onSay={(words, operationId) => ask("command.run", { spaceId, command: { type: "observation.record" as const, operationId, taskId,
                  deliveryId: delivery!.id, observer: me, observerKind: "human", result: "used", evidence: words, reason: words, opinionBaseline: { taskRevisionId: task.currentRevisionId, expectedVersion: task.version } } })} />
                : <Review key={delivery!.id} check={marks} places={asked} others={others} online={online} waitingFor={waitingFor} busy={handing} out={!!out}
                    taken={taken?.delivery === delivery!.id ? taken.said : null} trouble={handTrouble} onTouch={() => setHandTrouble(null)} onSubmit={said => void submit(said)} onStory={() => setChosen("spec")} />}
            </div>
          ) : lead === "use" ? (
            <div className={column}>
              <Use key={delivery?.id ?? ""} taskId={taskId} deliveryId={delivery?.id ?? ""} records={records} asked={asksUse} where={detail.completion?.liveUse?.plan?.where ?? ""} online={online} name={name} day={day} onUse={liveUse} />
            </div>
          ) : (
            <Tabs value={leftTab} onValueChange={setLeftTab} className="flex min-h-0 flex-1 flex-col">
              <Bar tabs={[["story", "说明"], ["acceptance", acceptanceCount ? `验收 ${acceptanceCount}` : "验收"]]} />
              <TabsContent value="story" className={column}><Story detail={detail} /><OtherPictures /></TabsContent>
              <TabsContent value="acceptance" className={column}><Acceptance detail={detail} /></TabsContent>
            </Tabs>
          )}
        </section>
        {/* What is asked stands first: stacked, the column it is in goes above the other. */}
        <Tabs value={right} onValueChange={setChosen} className={`flex min-w-0 flex-1 flex-col @max-[860px]:min-h-[520px] @max-[860px]:flex-none ${asks.shown ? "@max-[860px]:order-first @max-[860px]:border-b" : ""}`}>
          <div className={asks.shown ? "max-h-[65%] flex-none overflow-y-auto border-b border-border px-5 py-4 @max-[860px]:max-h-none" : "hidden"}>
            <Asks asks={asks} memberOf={sessionId => members.find(member => member.sessionIds.includes(sessionId))}
              onOpenAgent={memberId => memberId === worker?.id ? setChosen("chat") : onOpenAgent(memberId)} />
          </div>
          <Bar tabs={rights} />
          <TabsContent value="before" className={column}>
            <Before detail={detail} asks={asks.state} owner={task.owner ? name(task.owner) : null} trier={proposal?.consumer ? name(proposal.consumer) : null}
              writer={unwritten(detail).length || !acceptanceCount ? tellMember(byRole(/需求/)) : null} leader={tellMember(byRole(/统筹|leader/i))} />
          </TabsContent>
          <TabsContent value="spec" className={column}><div className="flex flex-col gap-5"><Story detail={detail} /><h2 className="text-heading">怎样算完成</h2><Acceptance detail={detail} /><OtherPictures /></div></TabsContent>
          <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col">{worker && <AgentPage key={worker.id} member={worker} above={asks.ids} onOpenAgent={() => undefined} />}</TabsContent>
          <TabsContent value="handed" className={column}>{delivery && <Handed delivery={delivery} pull={handedPull} linked={handedPull ? [] : linked} who={name(delivery.actorId)} when={day(delivery.createdAt)} />}</TabsContent>
          <TabsContent value="records" className={column}><Records detail={detail} revisions={revisions} unread={!history.data && history.freshness !== "checking"} name={name} day={day} /></TabsContent>
        </Tabs>
      </div>
    </TaskImages>
  );
}

function Bar({ tabs }: { tabs: ReadonlyArray<readonly [string, string]> }) {
  return (
    <TabsList className="flex h-11 w-full flex-none justify-start gap-1 rounded-none border-0 border-b border-border bg-transparent px-3 py-0 shadow-none">
      {tabs.map(([id, words]) => <TabsTrigger key={id} value={id}
        className="h-full rounded-none border-b-2 border-solid border-transparent data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none">{words}</TabsTrigger>)}
    </TabsList>
  );
}
