/**
 * One Task (canvas boards TaskStates to TaskFields). Where the work has got to is at the head; on the left is what that step asks for, on the
 * right what it is, what was said about it and what happened. Something that is not there takes no room.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@evoloop/ui";
import { acceptanceConditions, taskOpinionPrompt, type TaskDetail } from "@evoloop/contracts";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import { preconditionText } from "@evoloop/contracts/acceptance-convention";
import { ArrowUpRight, Check, ExternalLink } from "lucide-react";
import type { Failure } from "../../shared/bridge";
import { sentPlace } from "../../shared/task-check";
import { nameOf, type TeamMember } from "../../shared/team";
import { clockTime, dayOf } from "../../shared/day";
import { goalTitle } from "../../shared/goal-map";
import { rowOf, nobodyTries } from "../../shared/steps";
import { ask, useLink, useResource, useSpace, useTaskCheck, useZone } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import { AgentPage } from "./AgentPage";
import { Age, NothingYet } from "./ReadState";
import { refusalWords } from "./agent/words";
import { useHeld } from "./today/held";
import { Asks, useTaskAsks } from "./task/Asks";
import { Before, type Tell } from "./task/Before";
import { Close, Handoff, givenWords, type Run } from "./task/Mine";
import { Full, readAnew } from "./task/Full";
import { neighboursOf, addressIn, askedInChat, knownName, linkedOf, named, peopleOf, whoseTurn } from "./task/side";
import { Handed } from "./task/Handed";
import { mergedAtOf, piecesOf } from "./task/pieces";
import { usePulls } from "./task/usePulls";
import { PiecesHanded } from "./task/PieceList";
import { observationOf, type Said } from "./task/judge";
import { useStands } from "./goals/useStands";
import { newest, asksMe, conversationSessionOf, currentDelivery, deliveryOf, mayRecordUse, othersSaw, othersWrote, phaseOf, placesOf, sentBackNow, standingOf, stepsOf, unwritten, wordsOf, type Phase } from "./task/model";
import { against, resultsOf } from "./task/results";
import { keptThenSent, newSince, readKept, readList, takenKey, wordingKey, type Kept } from "./task/kept";
import { notReceived, useSettleKept, useStanding, useTaken } from "./task/send";
import { notThere, useCurrent, useTrust } from "./trust";
import { askedOf, since } from "./today/order";
import { useStops } from "./today/useStops";
import { Opinion } from "./task/Opinion";
import { Records } from "./task/Records";
import { Review } from "./task/Review";
import { OtherPictures, TaskImages } from "./task/Pictures";
import { Acceptance, Story } from "./task/Spec";
import { Track } from "./task/Track";
import { LeftAlone } from "./task/LeftAlone";
import { awaitsOf, nextStep, type Awaits } from "./today/awaits";
import { colourOf } from "./goals/look";
import { placeDot } from "./agent/TaskCard";
import { Use, UseRecord } from "./task/Use";
import { Yours } from "./task/Yours";
import { situationOf } from "./task/held";
import { useStill } from "./task/still";
import { useHeldAt } from "./team/useFlow";
import { triedOf, useWho } from "./team/useWho";

type Back = { name: string; go: () => void };

export function TaskPage({ taskId, back, onOpenAgent, onOpenTask, spread: full, onSpread }: { taskId: string; /** The page it was opened from. */ back: Back;
  onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string, spread?: boolean) => void;
  /** Spread over the window: kept with the place in this window, and nowhere after it. */ spread: boolean; onSpread: (on: boolean) => void }) {
  const read = useResource("task", taskId);
  // The same function from one drawing to the next: what else listens for Esc keeps its turn before this.
  const told = useRef(onSpread);
  told.current = onSpread;
  const close = useCallback(() => told.current(false), []);
  useEsc(full ? close : back.go);
  return (
    <div className="appear @container flex min-h-0 flex-1 flex-col">
      {read.data ? <Loaded detail={read.data} back={back} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask} age={<Age read={read} />} full={full} onFull={onSpread} />
        : <><PageHead back={back} title="任务" /><NothingYet read={read} thing="任务" again={[{ name: "task", id: taskId }]} /></>}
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

function Loaded({ detail: live, back, age, onOpenAgent, onOpenTask, full, onFull }: { detail: TaskDetail; back: Back; age: ReactNode; onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string, spread?: boolean) => void;
  full: boolean; onFull: (on: boolean) => void }) {
  const space = useSpace(), spaceId = space.id, me = space.actorId, zone = useZone(), now = useNow(), online = useLink().state === "online", countedTo = useHeldAt(now);
  const taskId = live.task.id;
  const members = useResource("team").data?.members ?? [], naming = useWho(members), teamFile = useResource("teamFile").data;
  const stages = useResource("stages").data, goals = useResource("goals").data;
  const map = useResource("goalMap"), stands = useStands(map.data), standing = standingOf(stands, live);
  const signedIn = useResource("me").data, mayMessage = signedIn?.mayMessage !== false;
  const history = useResource("taskRevisions", taskId), revisions = history.data?.map(item => item.revision) ?? null;
  const assigned = useResource("taskAssignment", taskId), assignment = assigned.data?.assignment ?? null;
  // A queue the service does not have at all holds nothing; one that was not read says nothing.
  const line = useResource("taskLine", taskId), lineTrust = useTrust(line);
  const queue = notThere(line) ? { trust: "fresh" as const, entry: null } : { trust: lineTrust, entry: line.data?.entry ?? null };
  // What a press goes by: the Task and how it stands, who has it, and where the goal map puts it.
  const taskRead = useResource("task", taskId), meRead = useResource("me");
  const current = useCurrent(taskRead, assigned, map), { pulls } = usePulls(live, now);
  // What holds the page still goes by less: the Task is the service's, and what decides its time has been asked for, whether or not it was had.
  const heard = (read: { freshness: string }) => read.freshness === "current" || read.freshness === "failed";
  const asRead = taskRead.freshness === "current" && heard(map) && heard(meRead);

  /** Who an identity or a role is, as the sidebar calls it. */
  const name = (id: string): string => id === me ? "你" : nameOf(id, members, teamFile) ?? id.replace(/^(?:role|agent)-/, "");
  const day = (at: string) => !zone ? "" : dayOf(at, zone) === dayOf(now, zone) ? clockTime(at, zone)
    : new Date(at).toLocaleDateString("zh-CN", { timeZone: zone, month: "numeric", day: "numeric" });

  // ---- Which time it is ----------------------------------------------------------------------------------------------------------------------
  // What the service would turn down gets no buttons; and a Task naming no way of acceptance takes a person's word only with the right to decide.
  const takesMine = !signedIn || signedIn.mayAccept === true && signedIn.identityKind === "human" && (!!live.proposal?.acceptanceMode || signedIn.mayRelease);
  const real = phaseOf(live, me, standing), phase: Phase = real === "review" && !takesMine ? "doing" : real;
  // While the page waits for the person, the columns stay as they are read; at other times only which time it is waits for a hand on the page.
  // What their own press changes is no news to them: from that press on, the page goes straight along until somebody else has written something
  // of the Task. A press made while a change is already on offer does not take the offer away, and one the service turns down changed nothing.
  const [held, watch] = useHeld();
  const theirs = othersWrote(live, me);
  const [pressed, setPressed] = useState<readonly string[] | null>(null);
  const own = !!pressed && theirs.every(item => pressed.includes(item));
  const still = useStill(live, phase, { me, asRead, own, free: !held });
  const { detail, phase: shown, holding } = still, waitingToShow = holding || shown !== phase;
  /** `live` is the Task as it was read last: the bar, the conversation and what is asked go by it. `detail` is what is being read. */
  const { task, proposal } = detail;
  // Why what is read is no longer what is there, in the order it is said. A new revision with not a word changed is not the Task rewritten:
  // cancelling, closing and sending out a round write one too.
  const ended = !holding ? null : live.task.state === "cancelled" ? "任务取消了" : live.task.state === "done" && detail.task.state !== "done" ? "任务已经关了" : null;
  const rewritten = holding && (wordingKey(live.revision) !== wordingKey(detail.revision) || live.task.title !== detail.task.title);
  const another = ended ?? (!holding ? null : still.redelivered ? "又交了一版" : rewritten ? "任务改过了" : null);
  // Nothing is handed in of a delivery or a revision that is no longer the one.
  const newer = another ? `${another}，先看现在的` : holding && live.revision.id !== detail.revision.id ? "这件任务往下走了，先看现在的" : null;

  // One put under a goal after it was written says so only in the goal map, which the list goes by too.
  const goalId = map.data?.tasks.find(item => item.id === taskId)?.goalId ?? stages?.find(stage => stage.id === live.proposal?.stageId)?.goalId;
  const goal = goals?.items.find(item => item.id === goalId);
  const delivery = currentDelivery(detail);
  // What there is to show as handed in: of a closed Task, what it was closed on.
  const handed = deliveryOf(detail);
  // The pull request of this hand-in is the one its delivery names; a linked one that it does not name is the Task's, not what was handed in.
  // Its address: as the delivery wrote it, which may be in another repository than the number alone would find; else as the service read it.
  const written = handed ? addressIn(handed.artifactRef) : null;
  const number = handed ? pullRequestNumberOf(handed.artifactRef) ?? detail.completion?.pullRequest ?? null : null;
  const numbers = (of: TaskDetail) => (of.deliveries ?? []).map(item => pullRequestNumberOf(item.artifactRef));
  // A pull request that only a later hand-in names is not loose among what is being read: it comes with that hand-in.
  const later = holding ? numbers(live).filter(item => !numbers(detail).includes(item)) : [];
  const linked = linkedOf(pulls?.items ?? [], detail.deliveries ?? []).filter(item => !later.includes(item.number));
  const handedPull = number === null ? null : { number, url: written && pullRequestNumberOf(written) === number ? written : linked.find(item => item.number === number)?.url ?? null };
  // With nothing handed in of the Task as it stands there is only the Task's own, and the head opens that.
  const headPull = handedPull ?? (delivery ? null : linked.at(-1) ?? null);
  // Of the hand-in being looked at, not the newest: what the page holds still, the list holds still with it.
  const pieces = handed ? piecesOf(handed, proposal?.parts, pulls?.items ?? [], handedPull) : null;
  // Declared to be tried only after something has happened: until it is marked done the service turns a word down.
  const precondition = proposal?.acceptancePrecondition && proposal.acceptancePrecondition !== "none" ? proposal.acceptancePrecondition : null;
  const work = useResource("taskWork", taskId).data, { stops } = useStops();
  const readiness = work?.acceptanceConvention?.readiness;
  // It is read of the newest delivery on the Task as it now stands: what was last read of each is kept, for the one being looked at may be older.
  const [readied, setReadied] = useState<Readonly<Record<string, boolean>>>({});
  const readOf = work?.delivery?.deliveryId ?? currentDelivery(live)?.id;
  if (readOf && readiness && readied[readOf] !== (readiness === "ready")) setReadied({ ...readied, [readOf]: readiness === "ready" });
  const waitingFor = precondition && !(delivery && readied[delivery.id]) ? preconditionText[precondition] : null;
  useSettleKept({ taskId, title: task.title, now: [delivery?.id ?? "", detail.revision.id], words: wordingKey(detail.revision) });
  const asks = useTaskAsks(taskId);
  /** Every press on this page that records something goes through here. */
  const send = async (command: Parameters<Run>[0]) => {
    if (!waitingToShow) setPressed(theirs);
    const answer = await ask("command.run", { spaceId, command });
    if (!answer.ok || answer.value.status === "rejected") setPressed(null);
    // Something is handed in of what is there now: that what was marked before counts for nothing is over.
    else if (answer.value.status === "applied") setVoided(false);
    return answer;
  };

  // ---- Who can be told something ---------------------------------------------------------------------------------------------------------------
  const tellMember = (member: TeamMember | undefined): Tell | null => member?.chat && mayMessage ? { to: member.name, target: member.chat } : null;
  const byRole = (pattern: RegExp) => members.find(member => pattern.test(member.name));

  // The Session the Task was given to, as a row of the team when a resident agent holds it.
  const sessionId = conversationSessionOf(assignment, live.task.state);
  const waitingForMe = useResource("decisions").data;
  const worker: TeamMember | null = sessionId ? members.find(member => member.sessionId === sessionId)
    ?? { id: `task:${taskId}`, name: live.task.owner ? name(live.task.owner) : "智能体", roleId: live.task.owner, chat: { sessionKey: `owned:${sessionId}` }, sessionId, state: null, sessionIds: [sessionId] } : null;

  // ---- 等你看 ----------------------------------------------------------------------------------------------------------------------------------
  const places = placesOf(detail, me);
  const conditions = acceptanceConditions(detail.revision.acceptance);
  const opinion = proposal?.acceptancePurpose === "opinion" ? taskOpinionPrompt(task.content) : null;
  const asked = places.length ? places : [{ number: 0, how: "看一下交付的东西", expect: null, mine: null, said: null }];
  // What was marked for an earlier delivery or wording of the Task and never handed in counts for nothing: said once, and let go.
  const marks = useTaskCheck({ taskId, deliveryId: delivery?.id ?? "none", taskRevisionId: detail.revision.id });
  const [voided, setVoided] = useState(false);
  useEffect(() => { if (marks.stale) { setVoided(true); marks.dropStale(); } }, [marks]);

  // The hand-in: written down with the marks before it goes, and asked about until the service has said.
  const sentMark = marks.marks?.[sentPlace], out = readKept(sentMark && !sentMark.seen ? sentMark.words : undefined);
  const [handing, setHanding] = useState(false), [handTrouble, setHandTrouble] = useState<string | null>(null);
  // What I have on record of this delivery. One that the service took is waited for among them, and nothing more is handed in until then.
  const mine = (detail.observations ?? []).filter(item => item.deliveryId === delivery?.id && item.observer === me).map(item => item.id);
  const [sentCheck, tookCheck] = useTaken(takenKey(taskId, delivery?.id ?? "none", "check"), said => newSince(mine, said[2]));
  const taken = sentCheck ? new Map(readList<Said>(sentCheck.said[3]).map(item => [item.number, item.wrong] as const)) : null;
  const settle = (kept: Kept) => {
    if (!delivery) return;
    setVoided(false);
    tookCheck(kept);
    marks.clear();
  };
  useStanding(out && !handing ? out.operationId : null, "command", standing => {
    if (standing.state === "pending" || !out) return;
    if (standing.state === "applied") settle(out);
    else { setPressed(null); marks.mark(sentPlace, null); setHandTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived); }
  });
  const submit = async (said: Said[]) => {
    const record = delivery && observationOf(detail, delivery, conditions.length ? places : [], me, said);
    if (!record || current !== "current") return;
    setHanding(true); setHandTrouble(null);
    const kept = [record.result, record.reason, JSON.stringify(mine), JSON.stringify(said)];
    await keptThenSent(kept, record => marks.mark(sentPlace, { seen: false, words: JSON.stringify(record) }), async operationId => {
      const answer = await send({ ...record, operationId });
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (answer.ok && answer.value.status === "applied") settle({ operationId, said: kept });
      else { marks.mark(sentPlace, null); setHandTrouble(refusalWords(answer.ok ? (answer.value as { error: Failure }).error : answer.error)); }
    });
    setHanding(false);
  };
  const others = othersSaw(detail, me).map(item => ({ id: item.id, who: name(item.observer), words: wordsOf(item), good: item.result === "used" }));

  // ---- 做完了 ----------------------------------------------------------------------------------------------------------------------------------
  const records = detail.completion?.liveUse?.records ?? [];
  const useful = (detail.completion?.boundary === "used") && (records.length > 0 || !!detail.completion?.handedOver);
  const asksUse = mayRecordUse(detail, me);
  // What did not serve stays on top of what the Task is until somebody says it served; said of an earlier delivery, that is written on it.
  const lastUse = newest(records);
  const latest = newest(detail.deliveries)?.id;
  const complaint = lastUse?.result === "bad" ? <UseRecord record={lastUse} name={name} day={day} earlier={lastUse.deliveryId !== latest} /> : null;
  // Said to serve, and nothing more is asked of the person: one line over what the Task is says so, and the rest is among the records.
  const served = shown === "done" && !asksUse && lastUse?.result === "good" ? lastUse : null;

  const acceptanceCount = places.length;

  // With nothing recorded of its use and nobody here asked to use it, that side would be empty: what the Task is stands there instead.
  const lead: "review" | "use" | "spec" = shown === "review" && delivery && asksMe(detail, me) ? "review" : shown === "done" && useful && (asksUse || records.length > 0) && !served ? "use" : "spec";
  // Another delivery in the place of the one this page has shown for acceptance is said, unless the person handed it in themselves.
  const [seen, setSeen] = useState<string | null>(null);
  const [replaced, setReplaced] = useState(false);
  if (lead === "review" && delivery && seen !== delivery.id) {
    if (seen) setReplaced((delivery.submittedByActorId ?? delivery.actorId) !== me);
    setSeen(delivery.id);
  }
  // Asked for: all of it at once, from the top, on the side the person had turned to. Where the head said another delivery is there, it is not
  // said again.
  const columns = useRef<HTMLDivElement>(null);
  const [turned, setTurned] = useState(0), toTop = useRef(false);
  // The columns cannot be put back to their top while they are out of sight: then as soon as they are back.
  useLayoutEffect(() => {
    if (!toTop.current || full) return;
    toTop.current = false;
    columns.current?.querySelectorAll<HTMLElement>(".task-read").forEach(each => { each.scrollTop = 0; });
  }, [turned, full]);
  const takeNew = () => {
    still.take(); toTop.current = true; setTurned(count => count + 1); readAnew(`${spaceId}:${taskId}`);
    if (holding && still.redelivered) { setSeen(currentDelivery(live)?.id ?? seen); setReplaced(false); }
  };
  const changed = voided ? { words: "要看的换了，点的没交", dot: "bg-destructive" } : replaced && lead === "review" ? { words: "换成新一版了", dot: "bg-running" } : null;
  const yours = served ? null : <Yours observations={(detail.observations ?? []).filter(item => item.deliveryId === handed?.id && item.observer === me)} opinion={!!opinion} flowName={proposal?.flowName} />;
  const rights: Array<[string, string]> = [
    ...shown === "draft" ? [["before", "开工前"] as [string, string]] : [],
    ...lead !== "spec" ? [["spec", "说明"] as [string, string]] : [],
    ...shown !== "draft" && handed ? [["handed", "交来的"] as [string, string]] : [],
    ...worker ? [["chat", "对话"] as [string, string]] : [],
    ["records", "记录"],
  ];
  // The bar writes names into sentences: one nobody here answers to is 别人, never its identifier.
  // Of a Task rewritten since what is being read, what was written after it is not among what is read.
  const readRevisions = holding && live.revision.id !== detail.revision.id && revisions ? revisions.filter(item => item.createdAt <= detail.revision.createdAt) : revisions;
  const stillWaiting = live.proposal?.acceptancePrecondition && live.proposal.acceptancePrecondition !== "none" && readiness !== "ready"
    ? preconditionText[live.proposal.acceptancePrecondition] : null;
  // Whether anybody has it the Task itself does not say: its row in the list and the team do.
  const row = work?.phase ? rowOf(work, standing, stops.some(each => each.taskId === taskId)) : null;
  const mergedFor = (of: TaskDetail) => {
    const handed = currentDelivery(of), at = handed && mergedAtOf(handed, of.completion?.pullRequest ?? null, pulls?.items ?? []);
    return at && now - Date.parse(at) >= 24 * 60 * 60_000 ? `合了 ${since(at, now)}` : null;
  };
  const trier = triedOf(naming, work?.phase ? work : null, standing), tried = trier && (trier.name ?? trier.it);
  const stepsFor = (of: TaskDetail) => stepsOf(of, me, id => knownName(id, me, members, teamFile) ?? "别人", of === live ? stillWaiting : waitingFor, named(standing), revisions, zone, row, mergedFor(of), of === live ? tried : undefined);
  const steps = stepsFor(live);
  const myTry = steps.some(step => step.name === "试" && step.state === "now" && step.tone === "yours");
  // How far the acceptance has got, on its tab. What the bar calls tried or sent back is said in the same words here.
  const results = resultsOf(detail, conditions), { failed, unseen } = results, worst = against(results);
  // That real use did not serve is why it is sent back, where it is: said before 退回了.
  const misused = results.misused && !failed;
  const accepts = (holding ? stepsFor(detail) : steps).find(step => step.name === "试")?.state === "done";
  const acceptanceTab = !acceptanceCount ? "验收" : proposal?.acceptancePurpose === "opinion" ? `验收 ${acceptanceCount}`
    : accepts && !worst ? "验收 过了" : !misused && !(accepts && !unseen) && sentBackNow(detail) ? "验收 退回了"
      // Once it is handed over the trying counts as done whatever was found since: the worst of what stands against it is said.
      : worst && (accepts || misused) ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${worst.dot}`} />验收 {worst.words}</span> : `验收 ${results.passed}/${acceptanceCount}`;
  // Why it is somebody else's turn, where the steps do not say: none of them is being done, or the Task never said what the person is to do.
  const heldBy = standing?.place !== "waiting_other" ? null
    : work?.reader?.kind === "purpose-unspecified" ? { words: `等${named(standing)!.waitingOn ?? "负责的人"}写明`, whole: `等${named(standing)!.waitingOn ?? "负责的人"}写明要你验收还是给意见` }
      : standing.waitingOn && !steps.some(step => step.state === "now") ? { words: `等${named(standing)!.waitingOn}`, whole: undefined } : null;

  const [chosen, setChosen] = useState<string | null>(null);
  // Stacked in a narrow window the records are further down: asked for, they are brought into view.
  const tabs = useRef<HTMLDivElement>(null);
  const [reveal, setReveal] = useState(0);
  useEffect(() => { if (reveal) tabs.current?.scrollIntoView({ block: "nearest" }); }, [reveal]);
  // The piece asked for in 交来的; let go on turning to any side, so that coming back later moves nothing.
  const [to, setTo] = useState<{ key: string; times: number } | null>(null);
  const toRecords = () => { setTo(null); setChosen("records"); setReveal(count => count + 1); };
  const choose = (side: string) => { setTo(null); setChosen(side); };
  const showPiece = (key: string) => { setChosen("handed"); setTo(was => ({ key, times: (was?.times ?? 0) + 1 })); };
  const handedList = pieces && <PiecesHanded pieces={pieces} onShow={showPiece} />;
  const right = rights.some(([id]) => id === chosen) ? chosen! : shown === "doing" && worker ? "chat" : rights[0]![0];
  // Left alone (放着没动): whom it waits for and for how long stands under the steps, with what comes next.
  const listed = useResource("openWork").data?.tasks.find(item => item.id === taskId);
  const alone = standing?.stale && listed?.at ? { task: listed, at: listed.at, standing } : null;
  // Whom it waits for is who the bar under the head says: who tries it, whom a stopped one is with, who is to say what is asked of it.
  const waitsFor = (): Awaits => {
    const { at, standing: on } = alone!, told = named(on)!.waitingOn;
    if (work?.reader?.kind === "purpose-unspecified") return told ? { before: "等", name: told, after: "写明要你验收还是给意见", waits: null }
      : { before: "等负责的人写明要你验收还是给意见", name: null, after: "", waits: null };
    if (on.stopped) return worker ? { before: "", name: worker.name, after: `，${on.stopped}`, waits: null } : { before: on.stopped, name: null, after: "", waits: null };
    if (at.waits === "try" && !at.task && tried !== undefined) return tried ? { before: "等", name: tried, after: "试", waits: "try" }
      : { before: nobodyTries, name: null, after: "", waits: "try" };
    return awaitsOf(alone!.task, on, id => map.data?.tasks.find(each => each.id === id)?.title);
  };
  const awaited = alone ? waitsFor() : null;
  const stoodSince = alone?.standing.since ?? alone?.at.since ?? null;
  const next = alone && awaited && !alone.standing.stopped ? nextStep(awaited, alone.at, acceptanceCount, steps.some(step => step.name === "上线" && step.state !== "done"),
    { flow: work?.flowSteps?.filter(each => each.required && each.state !== "passed"), opinion: proposal?.acceptancePurpose === "opinion" }) : null;
  const namesakes = awaited?.name ? members.filter(member => member.name === awaited.name) : [];
  // Spread, the line under the head is not on screen: the step it is at says how long by itself.
  const spreadSteps = !alone ? steps : steps.map(step => step.state === "now" && !step.since ? { ...step, since: stoodSince } : step);
  // The next step speaks of the lines below: they are what is shown, where it is said as the page opens. Later, or once the person has done
  // anything on that side, what is being read is never switched under them.
  const [leftTab, setLeftTab] = useState<string | null>(null), story = leftTab ?? "story";
  const opened = useRef(Date.now()), below = !!next?.includes("照下面");
  useLayoutEffect(() => { if (below && Date.now() - opened.current < 5_000) setLeftTab(was => was ?? "acceptance"); }, [below]);
  const hold = () => { if (leftTab === null) setLeftTab(story); };
  // The one named is who makes it: the talk with them is brought into view, with the box ready to be typed in.
  const [typing, setTyping] = useState(0);
  useEffect(() => {
    if (!typing) return;
    // Brought into view whether or not there is a box to type in. The talk is drawn a moment after its tab is turned to: the box is looked for
    // over the next few frames.
    tabs.current?.scrollIntoView({ block: "nearest" });
    let frame = 0, left = 30;
    const look = () => {
      const box = tabs.current?.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
      if (box) return box.focus();
      if (--left) frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [typing]);
  const toChat = () => { setChosen("chat"); setTyping(count => count + 1); };

  const liveUse = (result: "good" | "bad", seen: string, operationId: string) => send({ type: "task.liveUse.record" as const, operationId, taskId,
    deliveryId: delivery?.id ?? "", usedAt: new Date().toISOString(), where: detail.completion?.liveUse?.plan?.where ?? "", seen, result });

  // ---- What the Task itself waits for me to do ----------------------------------------------------------------------------------------------------
  const personal = live.personalHandoff;
  const given = personal && live.task.state !== "done" && live.task.state !== "cancelled" ? givenWords(personal, me, name) : null;
  // Where the goal map says it waits for me, the record says for what: the words 今天 puts on its card.
  const closing = standing?.place === "waiting_you" && live.task.state !== "done" && live.task.state !== "cancelled" && !given && askedOf(live, me, standing) === "关闭";
  const closed = currentDelivery(live);
  const passed = (live.observations ?? []).filter(item => item.deliveryId === closed?.id && item.result === "used").at(-1);
  const accepted = passed ? wordsOf(passed) : "验收通过";
  // Of the Task as read last, as is everything the closing box says and presses: the tab beside it counts what is being read.
  const found = resultsOf(live, acceptanceConditions(live.revision.acceptance));
  const situation = useMemo(() => situationOf(live), [live]);
  const run: Run = send;

  const column = "task-read min-h-0 flex-1 overflow-y-auto px-5 py-5";
  const spread = <button type="button" aria-label="铺满" title="铺满" onClick={() => onFull(true)} className="window-still ml-auto flex size-8 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected hover:text-foreground">
    <ArrowUpRight size={16} aria-hidden="true" /></button>;
  /** Back to the two columns, with the right one at what was asked for. */
  const two = (side?: string, piece?: string) => { onFull(false); if (piece) showPiece(piece); else if (side === "records") toRecords(); else if (side) choose(side); };
  return (
    <TaskImages taskId={taskId} detail={detail}>
      {/* News goes in the head, which is always there: nothing under the person's hand moves when it arrives. */}
      <PageHead key={taskId} back={back} title={full ? goal ? goalTitle(goal) : "任务" : task.title} long
        actions={<>
          {/* Spread, the page goes along with what is written, except while it waits for the person: at other times there is nothing to offer. */}
          {waitingToShow && (holding || !full) && <span role="status" className="flex items-center gap-2 px-1 text-label">
            {another ?? `这件任务往下走了${phase === "review" ? "，等你看" : phase === "done" && mayRecordUse(live, me) && standing?.forYou ? "，等你去用" : ""}`}
            <button type="button" onClick={takeNew} className="h-7 rounded-md border border-line-strong px-2.5 font-semibold hover:bg-selected">看现在的</button></span>}
          {full ? <button type="button" onClick={() => two(worker ? "chat" : undefined)} className="h-8 rounded-md border border-line-strong px-3 text-label font-semibold hover:bg-selected">{worker ? "聊这件" : "回两栏"}</button>
            : headPull?.url && <button type="button" onClick={() => void ask("external.open", { url: headPull.url! })} className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-label hover:bg-selected">
              <ExternalLink size={14} aria-hidden="true" />打开 PR {headPull.number}</button>}
        </>}>
        {changed && <span role="status" className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${changed.dot}`} />{changed.words}</span>}
        {goal && !changed && !full && <span className="truncate">{goalTitle(goal)}</span>}
        {(full && !holding ? phase : shown) === "cancelled" && <span>已经取消</span>}
        {heldBy && !alone && !changed && !full && <span className="flex-none" title={heldBy.whole}>{heldBy.words}</span>}
        {age}
      </PageHead>
      <div className={`flex-none border-b border-border px-5 py-3 ${full ? "hidden @max-[860px]:block" : ""}`}>
        <Track steps={full ? spreadSteps : !alone || !awaited ? steps : steps.map(step => step.state !== "now" ? step : { ...step, since: null, ...(awaited.name || step.note === awaited.before) && { note: "" } })} now={alone ? countedTo : now} day={day} /></div>
      {awaited && !full && <div className="flex-none px-5 pt-3">
        <LeftAlone awaited={awaited} long={stoodSince && since(stoodSince, countedTo)} next={next} dot={placeDot(colourOf(alone!.standing))}
          whom={namesakes.length === 1 ? namesakes[0] : undefined} onOpenAgent={memberId => memberId === worker?.id ? toChat() : onOpenAgent(memberId)} /></div>}
      {/* Only put out of sight while the Task is spread: what is half typed or half pressed in them stays, and nothing there takes the keyboard. */}
      <div ref={columns} className={full ? "hidden" : "flex min-h-0 flex-1 flex-col"} inert={full}>
      {given && personal && (personal.recipientActorId === me || personal.assignedBy === me && (personal.state === "submitted" || personal.state === "returned"))
        ? <Handoff key={taskId} situation={situation} detail={live} me={me} name={name} online={online} current={current} may={signedIn?.mayAccept !== false} run={run} />
        : closing && closed && <Close key={closed.id} situation={situation} detail={live} deliveryId={closed.id} accepted={accepted} found={found} online={online} current={current} may={signedIn?.mayClose !== false} run={run} />}
      <div ref={watch} className="task-read flex min-h-0 flex-1 overflow-hidden @max-[860px]:flex-col @max-[860px]:overflow-y-auto">
        <section aria-label={lead === "review" ? "请你看" : lead === "use" ? "真用下来" : "说明和验收"} onPointerDownCapture={hold} onWheelCapture={hold} onKeyDownCapture={hold} className="flex min-w-0 flex-1 flex-col border-r border-border @max-[860px]:flex-none @max-[860px]:border-r-0 @max-[860px]:border-b">
          {lead === "review" ? (
            <div className={`${column} flex flex-col gap-3.5`}>
              {opinion ? <Opinion key={delivery!.id} newer={newer} handed={handedList} situation={situation} taskId={taskId} deliveryId={delivery!.id} question={opinion} mine={mine} online={online} current={current} waitingFor={waitingFor} onSay={(words, operationId) => send({ type: "observation.record" as const, operationId, taskId,
                  deliveryId: delivery!.id, observer: me, observerKind: "human", result: "used", evidence: words, reason: words, opinionBaseline: { taskRevisionId: live.task.currentRevisionId, expectedVersion: live.task.version } })} />
                : <Review key={delivery!.id} newer={newer} situation={situation} marksOf={{ taskId, deliveryId: delivery!.id, revisionId: detail.revision.id }} check={marks} places={asked} others={others} online={online} current={current} waitingFor={waitingFor} busy={handing} out={!!out}
                    back={sentCheck !== null} taken={taken} trouble={handTrouble} onTouch={() => setHandTrouble(null)} onSubmit={said => void submit(said)} onStory={() => choose("spec")} handed={handedList} />}
              {opinion && yours}
            </div>
          ) : lead === "use" ? (
            <div className={`${column} flex flex-col gap-3.5`}>
              {yours}
              <Use key={delivery?.id ?? ""} newer={newer} handed={handedList} situation={situation} taskId={taskId} deliveryId={delivery?.id ?? ""} latest={latest} records={records} mine={records.filter(record => record.actorId === me && record.deliveryId === delivery?.id).map(record => record.id)}
                asked={asksUse} plan={detail.completion?.liveUse?.plan ?? {}} due={!!standing?.forYou} zone={zone} human={signedIn?.identityKind === "human"} online={online} current={current} name={name} day={day} onUse={liveUse} />
            </div>
          ) : (
            <>
              <Tabs value={story} onValueChange={setLeftTab} className="flex min-h-0 flex-1 flex-col">
                {/* What was said of it stands in the row of tabs: no height of its own, so both sides' tabs stay level. */}
                <Bar tabs={[["story", "说明"], ["acceptance", acceptanceTab]]} end={<>
                  {served && (
                    <p role="status" className="flex min-w-0 items-center gap-1.5 pr-1 font-semibold">
                      <Check size={16} aria-hidden="true" className="flex-none text-(--role-green)" /><span className="truncate">{name(served.actorId)} {day(served.createdAt)} 说好用</span>
                      {served.deliveryId !== latest && <span className="flex-none text-label font-normal text-muted-foreground">上一版的</span>}
                    </p>
                  )}
                  {spread}
                </>} />
                <TabsContent value="story" className={column}><div className="flex flex-col gap-5">{complaint}{yours}<Story detail={detail} /><OtherPictures /></div></TabsContent>
                <TabsContent value="acceptance" className={column}><Acceptance detail={detail} pulls={pulls} name={name} myTry={myTry} onRecords={toRecords} /></TabsContent>
              </Tabs>
            </>
          )}
        </section>
        {/* What is asked stands first: stacked, the column it is in goes above the other. */}
        <Tabs ref={tabs} value={right} onValueChange={choose} className={`flex min-w-0 flex-1 flex-col @max-[860px]:min-h-[520px] @max-[860px]:flex-none ${asks.shown ? "@max-[860px]:order-first @max-[860px]:border-b" : ""}`}>
          <div className={asks.shown ? "max-h-[65%] flex-none overflow-y-auto border-b border-border px-5 py-4 @max-[860px]:max-h-none" : "hidden"}>
            <Asks asks={asks} memberOf={sessionId => members.find(member => member.sessionIds.includes(sessionId))}
              onOpenAgent={memberId => memberId === worker?.id ? setChosen("chat") : onOpenAgent(memberId)} />
          </div>
          <Bar tabs={rights} end={lead !== "spec" ? spread : null} />
          <TabsContent value="before" className={column}>
            <Before situation={situation} detail={detail} asks={asks.state} current={current} given={given} queue={queue} owner={task.owner ? name(task.owner) : null} trier={proposal?.consumer ? name(proposal.consumer) : null}
              writer={unwritten(detail).length || !acceptanceCount ? tellMember(byRole(/需求/)) : null} leader={tellMember(byRole(/统筹|leader/i))} />
          </TabsContent>
          <TabsContent value="spec" className={column}><div className="flex flex-col gap-5">{lead !== "use" && complaint}<Story detail={detail} /><h2 className="text-body font-semibold">怎样算完成</h2><Acceptance detail={detail} pulls={pulls} name={name} myTry={myTry} onRecords={toRecords} /><OtherPictures /></div></TabsContent>
          <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col">{worker && <AgentPage key={worker.id} member={worker} above={asks.ids} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask} taskHere={taskId} />}</TabsContent>
          <TabsContent value="handed" className="flex min-h-0 flex-1 flex-col overflow-y-auto">{handed && <Handed listed={lead !== "spec"} onShow={showPiece} delivery={handed} pull={handedPull} linked={handedPull ? [] : linked} read={pulls?.items ?? []} who={name(handed.actorId)} when={day(handed.createdAt)} pieces={pieces} to={to} />}</TabsContent>
          <TabsContent value="records" className={column}><Records detail={detail} revisions={readRevisions} unread={!history.data && history.freshness !== "checking"}
            name={id => knownName(id, me, members, teamFile) ?? "别人"} day={day} /></TabsContent>
        </Tabs>
      </div>
      </div>
      {full && <Full key={turned} detail={detail} standing={standing} steps={spreadSteps} now={alone ? countedTo : now} day={day} name={name} complaint={complaint}
        turn={whoseTurn(live, me, standing, id => map.data?.tasks.find(item => item.id === id)?.title,
          asks.state === "asked" ? "card" : worker && askedInChat(waitingForMe, worker.sessionIds, taskId, new Date(now)) ? "chat" : null, steps.find(step => step.state === "now")?.name === "试" ? tried : undefined)}
        people={peopleOf(detail, readRevisions, id => knownName(id, me, members, teamFile))} handed={handed} pull={handedPull} pieces={pieces} linked={handedPull ? [] : linked} pulls={pulls} onTwo={two} around={neighboursOf(stands, taskId)} mapAge={<Age read={map} />} onOpenTask={id => onOpenTask(id, true)} />}
    </TaskImages>
  );
}

/** `end`: what stands at the right of the row and is not one of its tabs. */
function Bar({ tabs, end = null }: { tabs: ReadonlyArray<readonly [string, ReactNode]>; end?: ReactNode }) {
  return (
    <div className="flex h-11 flex-none items-center border-b border-border pr-2">
      <TabsList className="flex h-full flex-1 justify-start gap-1 rounded-none border-0 bg-transparent px-3 py-0 shadow-none">
        {tabs.map(([id, words]) => <TabsTrigger key={id} value={id}
          className="h-full rounded-none border-b-2 border-solid border-transparent data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none">{words}</TabsTrigger>)}
      </TabsList>
      {end}
    </div>
  );
}
