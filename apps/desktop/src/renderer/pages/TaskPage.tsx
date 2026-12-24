/**
 * One Task (canvas boards TaskStates to TaskFields). Where the work has got to is at the head; on the left is what that step asks for, on the
 * right what it is, what was said about it and what happened. Something that is not there takes no room.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@evoloop/ui";
import { acceptanceConditions, taskOpinionPrompt, type TaskDetail } from "@evoloop/contracts";
import { ExternalLink } from "lucide-react";
import type { TeamMember } from "../../shared/team";
import { dayOf } from "../../shared/day";
import { ask, useLink, useResource, useSpace, useTaskCheck, useZone } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import { AgentPage } from "./AgentPage";
import { Age, NothingYet } from "./ReadState";
import { refusalWords } from "./agent/words";
import { useHeld } from "./today/held";
import { Before, type Tell } from "./task/Before";
import { observationOf, type Said } from "./task/judge";
import { asksMe, currentDelivery, othersSaw, phaseOf, placesOf, stepsOf, unwritten, type Phase } from "./task/model";
import { Records } from "./task/Records";
import { Review, type Handed, type Judged } from "./task/Review";
import { SentBack } from "./task/SentBack";
import { Acceptance, Story } from "./task/Spec";
import { Track } from "./task/Track";
import { Use } from "./task/Use";
import { checking, notReceived, useKeptOperation, useWaiting } from "./task/useWaiting";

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

const reply = async (spaceId: string, command: { type: "observation.record" | "task.liveUse.record" } & Record<string, unknown>): Promise<Judged> => {
  const answer = await ask("command.run", { spaceId, command });
  if (!answer.ok) return { status: "refused", why: refusalWords(answer.error) };
  return answer.value.status === "applied" ? { status: "applied" } : answer.value.status === "unconfirmed" ? { status: "unconfirmed", operationId: answer.value.operationId }
    : { status: "refused", why: refusalWords(answer.value.error) };
};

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
  // While the person is reading or pressing here, what is under their hand stays: the change is offered instead.
  const [held, watch] = useHeld();
  const [shown, setShown] = useState(phase);
  // What was begun on this delivery is finished here, though the first thing said to be wrong has already sent it back.
  const [judged, setJudged] = useState<string | null>(null);
  const staying = shown === "review" && !!delivery && judged === delivery.id;
  if (shown !== phase && !held && !staying) setShown(phase);
  const waitingToShow = shown !== phase && !staying;

  // ---- Who can be told something ---------------------------------------------------------------------------------------------------------------
  const tellMember = (member: TeamMember | undefined): Tell | null => member?.chat && mayMessage ? { to: member.name, send: async words => {
    const answer = await ask("chat.send", { spaceId, target: member.chat!, content: words });
    return answer.ok ? null : refusalWords(answer.error);
  } } : null;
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

  const [sent, setSent] = useState<{ delivery: string; words: string } | null>(null);
  // What was said to be wrong, while it is being made sure that the author got it.
  const [chasing, setChasing] = useState<{ delivery: string; words: string } | null>(null), answered = useRef<object | null>(null);
  const author = task.owner ? name(task.owner) : "作者";
  /** Says it to the author in their Session, where the service does not send it back by itself. */
  const passOn = async (delivery: string, words: string) => {
    const told = !!sessionId && mayMessage && (await ask("chat.send", { spaceId, target: { sessionKey: `owned:${sessionId}` }, content: `任务“${task.title}”不对：${words}` })).ok;
    // Named by who holds the Session the words went to: a Role may have several.
    const to = members.find(member => member.sessionIds.includes(sessionId ?? ""))?.name ?? author;
    setSent({ delivery, words: told ? `发给${to}了` : `还没发给${to}` });
  };
  const latest = useRef(passOn);
  latest.current = passOn;
  const onSentBack = useCallback((sentBack: boolean) => {
    if (!chasing || answered.current === chasing) return;
    answered.current = chasing;
    setChasing(null);
    if (sentBack) setSent({ delivery: chasing.delivery, words: `已经退回给${author}` });
    else void latest.current(chasing.delivery, chasing.words);
  }, [chasing, author]);
  const submit = async (said: Said[]): Promise<{ how: Judged; handed: Handed }> => {
    const record = delivery && observationOf(detail, delivery, conditions.length ? places : [], me, said);
    if (!record) return { how: { status: "refused", why: "还没看完，交不了。" }, handed: { result: "", reason: "" } };
    setJudged(delivery.id);
    return { how: await reply(spaceId, record), handed: { result: record.result, reason: record.reason } };
  };
  const accepted = (handed: Handed) => { if (delivery && handed.result === "failed") setChasing({ delivery: delivery.id, words: handed.reason }); };
  const arrived = (handed: Handed) => (detail.observations ?? []).some(item => item.deliveryId === delivery?.id && item.observer === me && item.result === handed.result && item.reason === handed.reason);
  const others = othersSaw(detail, me).map(item => ({ id: item.id, who: name(item.observer), words: item.reason, good: item.result === "used" }));

  // ---- The two sides ---------------------------------------------------------------------------------------------------------------------------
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

  const liveUse = async (result: "good" | "bad", seen: string) => reply(spaceId, { type: "task.liveUse.record", taskId, deliveryId: delivery?.id ?? "",
    usedAt: new Date().toISOString(), where: detail.completion?.liveUse?.plan?.where ?? "", seen, result });

  const column = "min-h-0 flex-1 overflow-y-auto px-5 py-5";
  return (
    <>
      <PageHead back={back} title={task.title}
        actions={pull && <button type="button" onClick={() => void ask("external.open", { url: pull.url })} className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-label hover:bg-selected">
          <ExternalLink size={14} aria-hidden="true" />打开 PR {pull.number}</button>}>
        {goal && <span className="truncate">{goal.outcome}</span>}
        {shown === "cancelled" && <span>已经取消</span>}
        {age}
      </PageHead>
      <div className="flex-none border-b border-border px-5 py-3"><Track steps={stepsOf(detail, me, name)} now={now} day={day} /></div>
      {waitingToShow && (
        <p role="status" className="flex flex-none items-center gap-3 border-b border-border bg-selected px-5 py-1.5 text-label">
          这件任务往下走了{phase === "review" ? "，等你看" : ""}
          <button type="button" onClick={() => setShown(phase)} className="rounded-sm font-semibold underline-offset-4 hover:underline">看现在的</button>
        </p>
      )}
      {voided && <p role="status" className="flex-none border-b border-border bg-selected px-5 py-1.5 text-label">这件任务要看的换过了，之前点的没交出去，作废了</p>}
      {chasing && <SentBack deliveryId={chasing.delivery} onAnswer={onSentBack} />}
      <div ref={watch} className="flex min-h-0 flex-1 overflow-hidden @max-[860px]:flex-col @max-[860px]:overflow-y-auto">
        <section aria-label={lead === "review" ? "请你看" : lead === "use" ? "真用下来" : "说明和验收"} className="flex min-w-0 flex-1 flex-col border-r border-border @max-[860px]:flex-none @max-[860px]:border-r-0 @max-[860px]:border-b">
          {lead === "review" ? (
            <div className={`${column} flex flex-col`}>
              {opinion ? <Opinion taskId={taskId} question={opinion} online={online} arrived={words => arrived({ result: "used", reason: words })} onSay={words => reply(spaceId, { type: "observation.record", taskId, deliveryId: delivery!.id, observer: me, observerKind: "human",
                  result: "used", evidence: words, reason: words, opinionBaseline: { taskRevisionId: task.currentRevisionId, expectedVersion: task.version } })} />
                : <Review key={delivery!.id} taskId={taskId} check={marks} places={asked} others={others} online={online}
                    sent={sent && sent.delivery === delivery!.id ? sent.words : null} arrived={arrived} onSubmit={submit} onAccepted={accepted} onStory={() => setChosen("spec")} />}
            </div>
          ) : lead === "use" ? (
            <div className={column}>
              <Use taskId={taskId} me={me} records={records} asked={asksUse} where={detail.completion?.liveUse?.plan?.where ?? ""} online={online} name={name} day={day} onUse={liveUse} />
            </div>
          ) : (
            <Tabs value={leftTab} onValueChange={setLeftTab} className="flex min-h-0 flex-1 flex-col">
              <Bar tabs={[["story", "说明"], ["acceptance", acceptanceCount ? `验收 ${acceptanceCount}` : "验收"]]} />
              <TabsContent value="story" className={column}><Story detail={detail} /></TabsContent>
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
          <TabsContent value="spec" className={column}><div className="flex flex-col gap-5"><Story detail={detail} /><h2 className="text-heading">怎样算完成</h2><Acceptance detail={detail} /></div></TabsContent>
          <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col">{worker && <AgentPage key={worker.id} member={worker} onOpenAgent={() => undefined} />}</TabsContent>
          <TabsContent value="records" className={column}><Records detail={detail} name={name} day={day} /></TabsContent>
        </Tabs>
      </div>
    </>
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

/** A Task that asks for an opinion has one question and no checklist. */
function Opinion({ taskId, question, online, arrived, onSay }: { taskId: string; question: { context: string; question: string }; online: boolean;
  arrived: (words: string) => boolean; onSay: (words: string) => Promise<Judged> }) {
  const [out, keep] = useKeptOperation(`opinion:${taskId}`);
  const [words, setWords] = useState(out?.said[0] ?? ""), [busy, setBusy] = useState(false), [said, setSaid] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const locked = busy || !!out;
  useWaiting(out?.operationId ?? null, !!out && arrived(out.said[0]!), {
    done: () => { keep(null); setSaid(true); },
    refused: why => { keep(null); setTrouble(why); },
    lost: () => { keep(null); setTrouble(notReceived); },
  }, taskId);
  const say = async () => {
    if (locked || !words.trim()) return;
    setBusy(true); setTrouble(null);
    const how = await onSay(words.trim());
    setBusy(false);
    if (how.status === "applied") setSaid(true);
    else if (how.status === "unconfirmed") keep({ operationId: how.operationId, said: [words.trim()] });
    else setTrouble(how.why);
  };
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-heading">请你给意见</h2>
      <p className="select-text">{question.context}</p>
      <p className="select-text font-semibold">{question.question}</p>
      {said ? <p role="status" className="font-semibold">好了</p> : <>
        <textarea aria-label="你的意见" value={words} rows={4} maxLength={4000} readOnly={locked} onChange={event => setWords(event.target.value)}
          className="select-text rounded-md border border-line-strong bg-transparent px-2.5 py-2 outline-none focus-visible:shadow-[var(--focus-ring)]" />
        <button type="button" disabled={!words.trim() || locked || !online} onClick={() => void say()} className="h-[34px] self-start rounded-md bg-brand px-3.5 text-label font-semibold text-on-brand disabled:opacity-50">发给它</button>
      </>}
      {out && <p role="status" className="text-label text-text-secondary">{checking}</p>}
      {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
    </div>
  );
}
