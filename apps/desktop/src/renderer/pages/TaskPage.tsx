/**
 * One Task (canvas boards TaskStates to TaskFields). Where the work has got to is at the head; on the left is what that step asks for, on the
 * right what it is, what was said about it and what happened. Something that is not there takes no room.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@evoloop/ui";
import { acceptanceConditions, taskOpinionPrompt, type TaskDetail } from "@evoloop/contracts";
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
import { Before, type Tell } from "./task/Before";
import { handInOf, observationOf, type Said } from "./task/judge";
import { asksMe, currentDelivery, othersSaw, phaseOf, placesOf, stepsOf, unwritten, type Phase } from "./task/model";
import { keptThenSent, readKept, type Kept } from "./task/kept";
import { notReceived, useKept, useSay, useStanding } from "./task/send";
import { Opinion } from "./task/Opinion";
import { Records } from "./task/Records";
import { Review } from "./task/Review";
import { SentBack } from "./task/SentBack";
import { OtherPictures, TaskImages } from "./task/Pictures";
import { Acceptance, Story } from "./task/Spec";
import { Track } from "./task/Track";
import { Use } from "./task/Use";

type Back = { name: string; go: () => void };

export function TaskPage({ taskId, back }: { taskId: string; /** The page it was opened from. */ back: Back }) {
  const read = useResource("task", taskId);
  return (
    <div className="appear @container flex min-h-0 flex-1 flex-col">
      {read.data ? <Loaded detail={read.data} back={back} age={<Age read={read} />} />
        : <><PageHead back={back} title="任务" /><NothingYet read={read} thing="任务" /></>}
    </div>
  );
}

/** A time that is read off the head: it moves by the minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  return now;
}

function Loaded({ detail, back, age }: { detail: TaskDetail; back: Back; age: ReactNode }) {
  const space = useSpace(), spaceId = space.id, me = space.actorId, zone = useZone(), now = useNow(), online = useLink().state === "online";
  const { task, proposal } = detail, taskId = task.id;
  const members = useResource("team").data?.members ?? [];
  const stages = useResource("stages").data, goals = useResource("goals").data;
  const signedIn = useResource("me").data, mayMessage = signedIn?.mayMessage !== false;
  const assignment = useResource("taskAssignment", taskId).data?.assignment ?? null, pulls = useResource("taskPullRequests", taskId).data;

  /** Who an identity or a role is, as the sidebar calls it. */
  const name = (id: string): string => id === me ? "你" : members.find(member => member.roleId === id || member.sessionIds.includes(id))?.name ?? id.replace(/^(?:role|agent)-/, "");
  const day = (at: string) => dayOf(at, zone) === dayOf(now, zone) ? new Date(at).toLocaleTimeString("zh-CN", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : new Date(at).toLocaleDateString("zh-CN", { timeZone: zone, month: "numeric", day: "numeric" });

  const goal = goals?.items.find(item => item.id === stages?.find(stage => stage.id === proposal?.stageId)?.goalId);
  const pull = pulls?.items.find(item => item.number === detail.completion?.pullRequest)?.snapshot ?? pulls?.items.at(-1)?.snapshot ?? null;

  // ---- Which time it is ----------------------------------------------------------------------------------------------------------------------
  // What the service would turn down gets no buttons; and a Task naming no way of acceptance takes a person's word only with the right to decide.
  const takesMine = !signedIn || signedIn.mayAccept === true && signedIn.identityKind === "human" && (!!proposal?.acceptanceMode || signedIn.mayRelease);
  const real = phaseOf(detail, me), phase: Phase = real === "review" && !takesMine ? "doing" : real;
  const delivery = currentDelivery(detail);
  // Declared to be tried only after something has happened: until it is marked done the service turns a word down.
  const precondition = proposal?.acceptancePrecondition && proposal.acceptancePrecondition !== "none" ? proposal.acceptancePrecondition : null;
  const work = useResource("taskWork", taskId).data;
  const waitingFor = precondition && work?.acceptanceConvention?.readiness !== "ready" ? preconditionText[precondition] : null;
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

  // What was said to be wrong and is not yet known to have reached its author.
  const [owed, keepOwed] = useKept(`task-owed:${taskId}`);
  // Named by who holds the Session the words go to: a Role may have several.
  const author = members.find(member => member.sessionIds.includes(sessionId ?? ""))?.name ?? (task.owner ? name(task.owner) : "作者");
  const toAuthor = useSay(`task-say:${taskId}:back:${owed?.operationId ?? ""}`, sessionId && mayMessage ? { sessionKey: `owned:${sessionId}` } : null);
  const [returned, setReturned] = useState<string | null>(null), [looked, setLooked] = useState<string | null>(null);
  const owing = owed && delivery?.id === owed.said[0] ? owed : null;
  const tellAuthor = () => { if (owing) void toAuthor.send(`任务“${task.title}”不对：${owing.said[1]}`); };
  const latest = useRef(tellAuthor);
  latest.current = tellAuthor;
  const onSentBack = useCallback((sentBack: boolean) => {
    if (sentBack) { setReturned(`已经退回给${author}`); keepOwed(null); return; }
    setLooked(owing?.operationId ?? null);
    latest.current();
  }, [author, owing?.operationId, keepOwed]);
  // The author has the words, or has delivered again: nothing is owed any more.
  useEffect(() => {
    if (owed && toAuthor.state === "told") { setReturned(`发给${author}了`); keepOwed(null); }
    else if (owed && delivery && delivery.id !== owed.said[0]) keepOwed(null);
  }, [owed, toAuthor.state, author, delivery, keepOwed]);

  // The hand-in: written down with the marks before it goes, and asked about until the service has said.
  const sentMark = marks.marks?.[sentPlace], out = readKept(sentMark && !sentMark.seen ? sentMark.words : undefined);
  const [handing, setHanding] = useState(false), [handTrouble, setHandTrouble] = useState<string | null>(null);
  const [taken, setTaken] = useState<{ delivery: string; said: ReadonlyMap<number, string | null> } | null>(null);
  const settle = (kept: Kept) => {
    if (!delivery) return;
    // What is owed to the author is written before the marks go.
    if (kept.said[0] === "failed") keepOwed({ operationId: kept.operationId, said: [delivery.id, kept.said[1]!] });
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
    setJudged(delivery.id); setHanding(true); setHandTrouble(null); setReturned(null);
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
    ...worker ? [["chat", "对话"] as [string, string]] : [],
    ["records", "记录"],
  ];
  const [chosen, setChosen] = useState<string | null>(null);
  const right = rights.some(([id]) => id === chosen) ? chosen! : shown === "doing" && worker ? "chat" : rights[0]![0];
  const [leftTab, setLeftTab] = useState("story");

  const liveUse = (result: "good" | "bad", seen: string, operationId: string) => ask("command.run", { spaceId, command: { type: "task.liveUse.record" as const, operationId, taskId,
    deliveryId: delivery?.id ?? "", usedAt: new Date().toISOString(), where: detail.completion?.liveUse?.plan?.where ?? "", seen, result } });

  const column = "min-h-0 flex-1 overflow-y-auto px-5 py-5";
  return (
    <TaskImages taskId={taskId} detail={detail}>
      {/* News goes in the head, which is always there: nothing under the person's hand moves when it arrives. */}
      <PageHead back={back} title={task.title}
        actions={<>
          {waitingToShow && <span role="status" className="flex items-center gap-2 px-1 text-label">这件任务往下走了{phase === "review" ? "，等你看" : phase === "done" && asksUse ? "，等你真用" : ""}
            <button type="button" onClick={() => setShown(phase)} className="h-7 rounded-md border border-line-strong px-2.5 font-semibold hover:bg-selected">看现在的</button></span>}
          {returned ? <span role="status" className="px-1 text-label text-text-secondary">{returned}</span>
            : owing && (toAuthor.trouble || looked === owing.operationId || !sessionId) && <span role="status" className="flex items-center gap-2 px-1 text-label text-warning">
              {toAuthor.trouble ? `没发给${author}：${toAuthor.trouble}` : toAuthor.state === "waiting" ? `还没确认${author}收到` : `还没发给${author}`}
              {toAuthor.state === "idle" && sessionId && mayMessage && <button type="button" onClick={tellAuthor} className="h-7 rounded-md border border-line-strong px-2.5 font-semibold text-foreground hover:bg-selected">发给{author}</button>}
            </span>}
          {pull && <button type="button" onClick={() => void ask("external.open", { url: pull.url })} className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-label hover:bg-selected">
            <ExternalLink size={14} aria-hidden="true" />打开 PR {pull.number}</button>}
        </>}>
        {voided && <span role="status" className="text-warning">要看的换过了，之前点的没交，作废了</span>}
        {goal && !voided && <span className="truncate">{goal.outcome}</span>}
        {shown === "cancelled" && <span>已经取消</span>}
        {age}
      </PageHead>
      <div className="flex-none border-b border-border px-5 py-3"><Track steps={stepsOf(detail, me, name, waitingFor)} now={now} day={day} /></div>
      {owing && looked !== owing.operationId && <SentBack deliveryId={owing.said[0]!} onAnswer={onSentBack} />}
      <div ref={watch} className="flex min-h-0 flex-1 overflow-hidden @max-[860px]:flex-col @max-[860px]:overflow-y-auto">
        <section aria-label={lead === "review" ? "请你看" : lead === "use" ? "真用下来" : "说明和验收"} className="flex min-w-0 flex-1 flex-col border-r border-border @max-[860px]:flex-none @max-[860px]:border-r-0 @max-[860px]:border-b">
          {lead === "review" ? (
            <div className={`${column} flex flex-col`}>
              {opinion ? <Opinion taskId={taskId} question={opinion} online={online} onSay={(words, operationId) => ask("command.run", { spaceId, command: { type: "observation.record" as const, operationId, taskId,
                  deliveryId: delivery!.id, observer: me, observerKind: "human", result: "used", evidence: words, reason: words, opinionBaseline: { taskRevisionId: task.currentRevisionId, expectedVersion: task.version } } })} />
                : <Review key={delivery!.id} check={marks} places={asked} others={others} online={online} waitingFor={waitingFor} busy={handing} out={!!out}
                    taken={taken?.delivery === delivery!.id ? taken.said : null} trouble={handTrouble} onTouch={() => setHandTrouble(null)} onSubmit={said => void submit(said)} onStory={() => setChosen("spec")} />}
            </div>
          ) : lead === "use" ? (
            <div className={column}>
              <Use taskId={taskId} records={records} asked={asksUse} where={detail.completion?.liveUse?.plan?.where ?? ""} online={online} name={name} day={day} onUse={liveUse} />
            </div>
          ) : (
            <Tabs value={leftTab} onValueChange={setLeftTab} className="flex min-h-0 flex-1 flex-col">
              <Bar tabs={[["story", "说明"], ["acceptance", acceptanceCount ? `验收 ${acceptanceCount}` : "验收"]]} />
              <TabsContent value="story" className={column}><Story detail={detail} /><OtherPictures /></TabsContent>
              <TabsContent value="acceptance" className={column}><Acceptance detail={detail} /></TabsContent>
            </Tabs>
          )}
        </section>
        <Tabs value={right} onValueChange={setChosen} className="flex min-w-0 flex-1 flex-col @max-[860px]:min-h-[520px] @max-[860px]:flex-none">
          <Bar tabs={rights} />
          <TabsContent value="before" className={column}>
            <Before detail={detail} owner={task.owner ? name(task.owner) : null} trier={proposal?.consumer ? name(proposal.consumer) : null}
              writer={unwritten(detail).length || !acceptanceCount ? tellMember(byRole(/需求/)) : null} leader={tellMember(byRole(/统筹|leader/i))} />
          </TabsContent>
          <TabsContent value="spec" className={column}><div className="flex flex-col gap-5"><Story detail={detail} /><h2 className="text-heading">怎样算完成</h2><Acceptance detail={detail} /><OtherPictures /></div></TabsContent>
          <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col">{worker && <AgentPage key={worker.id} member={worker} onOpenAgent={() => undefined} />}</TabsContent>
          <TabsContent value="records" className={column}><Records detail={detail} name={name} day={day} /></TabsContent>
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
