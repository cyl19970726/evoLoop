/**
 * One conversation and the box under it, for every page that talks to an agent: the agent's page and one's own session page. What it did folds
 * into a line, what it waits for is chosen with one press. The head of the page is the caller's: it is handed what the conversation knows.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import type { ClosedDecision } from "@evoloop/contracts/decision-requests";
import type { NativeInputView, SessionTrouble } from "@evoloop/contracts/session-observation";
import { Button } from "@evoloop/ui";
import { ArrowDown, CornerDownRight } from "lucide-react";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { WorkspaceEntry, WorkspaceRecord, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { ChatTarget, ChatView, OutgoingMessage, Snapshot } from "../../../shared/bridge";
import { sessionsWaitingForYou, stillWaiting } from "../../../shared/team";
import { circling, troublesNow } from "../../../shared/troubles";
import { takingBack } from "../task/send";
import { ask, chatDraftKey, editMessage, useChat, useLink, useOffline, useResource, useResourceIf, useSpace, useZone } from "../../data/hooks";
import { LongList } from "../../list/LongList";
import "./agent.css";
import { letGoSince, useLetGo, useOtherAccount } from "./account";
import { Withdraw, withdrawHeld, withdrawMessage } from "./Withdraw";
import { refusalWords } from "./words";
import { Composer, type ComposerExtras } from "./Composer";
import { dropped, HangingBox } from "../../data/tray";
import { land } from "../session/landing";
import { Media } from "./Media";
import { WayIcon } from "./HowToSend";
import { useRise } from "./rise";
import { Standing, usePlaces } from "./Standing";
import { waitLine } from "./where";
import { useStop } from "./useStop";
import { useTakeBack, type FirstWords } from "./useTakeBack";
import { Troubles } from "./Troubles";
import { Said } from "./Said";
import { OpenFile, Changed, ChatContext, type ChatActions } from "./context";
import { changedIn } from "./files";
import { writtenFor, saidGoOn } from "./goOn";
import { planOf, timeSteps, type StepTimes } from "./plan";
import { PlanBar, type AtWork } from "./PlanBar";
import { sessionStates, triesAt } from "../../shell/state";
import { useUntil } from "../../shell/useUntil";
import { lastStop, ownWaiting, stoppedWork, waitingWords, waitsForStop, whileStopped, whileStopping, type Pressed } from "./stoppedWork";
import { useTrust } from "../trust";
import { useHold } from "./Release";
import { cardOf, GoButton, useGo, type Latest } from "./StopCard";
import { afterHelpers, byService, goingOn, handedIn, overWords } from "./helping";
import type { Card } from "./stop";
import type { OwnSessionHelper, OwnSessionPullRequestFailed } from "@evoloop/contracts/own-sessions";
import { notOpened } from "./prWords";
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import { lookedAtWork } from "./looked";
import { unheard } from "./Release";
import { Stopped } from "./Stopped";
import type { Line } from "./line";
import { useElsewhere } from "./elsewhere";
import { usePointing } from "./pointing";
import { Picked } from "./Picked";
import { askedAbout, pendingId, Question, withoutAdvice, type Pending } from "./Question";
import { Bubble, ButtonSaid, RowView } from "./RowView";
import { unsaidWait, useLate } from "./late";
import { doneIn, placeSending, rowBuilder, type Detail, type Receipt, type Row, type SentAt, type Step, waitReason, withHeld } from "./rows";

const column = "mx-auto w-full max-w-[1192px] px-7";
export function Empty({ words, children }: { words: string; children?: ReactNode }) {
  return <div className="flex flex-1 flex-col items-center justify-center gap-3 px-7"><p className="text-heading text-text-secondary">{words}</p>{children}</div>;
}

/** What was opened and answered in each chat, kept while the window lives: coming back shows the same. */
/** `bare`: the Turns seen under way before they listed any step. */
const memory = new Map<string, { open: Set<string>; details: Map<string, Detail>; receipts: Receipt[]; sentAt: Map<string, SentAt>; times: Map<string, StepTimes>; bare: Set<string>;
  /** The helpers last listed, and the Turn they were listed after. */ helpers?: { list: readonly OwnSessionHelper[]; turn: string | null } }>();
/** The button that stands on the strip once it has gone on by itself as often as it does: it only says go on. */
const goOnCard: Card = { mark: "amber", title: "", button: "say", line: null };
const noLine: ReadonlyArray<number | null> = [];
function kept(name: string) {
  let found = memory.get(name);
  if (!found) memory.set(name, found = { open: new Set(), details: new Map(), receipts: [], sentAt: new Map(), times: new Map(), bare: new Set() });
  return found;
}

const keyOf = (row: Row) => row.id;

/** Whom the conversation is with. A row of the team is one; a session of one's own says the same of itself. */
export interface Speaker {
  id: string;
  name: string;
  /** Null: no role other pages could name it by. */
  roleId: string | null;
  /** All open Sessions of it: what they ask is asked here. */
  sessionIds: readonly string[];
  /** Said by the head while the conversation itself does not know. Null: not known. */
  state: ProjectSessionState | null;
  troubles?: readonly SessionTrouble[] | undefined;
  /** When the service asks the model again for what it was told. */
  retryAt?: string | undefined;
  /** One's own Session, by its ID there: what stops its helpers goes by that. `helpers`: some are at work, as far as is known. */
  own?: { id: string; helpers: boolean; /** Those it opened, as the service lists them; left out when none are, and when that is not known. */ list?: readonly OwnSessionHelper[]; /** Its pull request was asked for and is not there as it was to be. */ prFailed?: OwnSessionPullRequestFailed | undefined; /** The last time another AI was asked to look at what it changed. */ review?: OwnSessionReviewBrief } | undefined;
}
/** What the conversation knows about itself, for the head of the page around it. */
export interface ChatHead {
  offline: boolean;
  /** A stop it comes back from by itself, or a wait until the service asks the model again. */
  resuming: boolean;
  /** When it does. */
  retryAt?: string | undefined;
  state: ProjectSessionState | null;
  /** It works and gets nowhere. */
  stuck: boolean;
  asks: boolean;
  /** What it asks, when a card for it is on the page. */
  asked: string;
  /** The Turn waits for an answer. */
  stopped: boolean;
  entries: readonly WorkspaceEntry[];
  turns: readonly WorkspaceTurn[];
}

/** `above`: what is asked and already stands elsewhere on this page: its card is not drawn a second time in the chat. */
export function Chat({ who, target, head, onOpenAgent, onOpenTask, taskHere, above, marks, composer, opening, first = null, making = false, footer, area = "", note = null }: { who: Speaker; target: ChatTarget; head: (chat: ChatHead) => ReactNode; onOpenAgent: (memberId: string) => void;
  /** A Task's card opens its page; `taskHere`: the Task whose page this chat stands on, which is not opened again. */
  onOpenTask?: ((taskId: string) => void) | undefined; taskHere?: string | undefined; above?: ReadonlySet<string> | undefined;
  /** What else happened here, each a line where it happened. */
  marks?: readonly Receipt[] | undefined;
  /** What the box of this page has beyond words. */
  composer?: ComposerExtras;
  /** Drawn while nothing is in the conversation yet, instead of the line that asks for the first words. */
  opening?: ReactNode;
  /** The words a session of one's own was opened with, while no Turn has taken them. */
  first?: FirstWords | null;
  /** Its Session is still being made: the opening words stand, the strip says so, and the box takes words that are sent once it is made. */
  making?: boolean;
  /** Stands where the box does, on a page where nothing can be said now. */
  footer?: ReactNode;
  /** More of how the part above the box is laid out, on a page that lays something over it. */
  area?: string;
  /** What happened to this conversation's work outside it, on the strip while it has nothing else to say. */
  note?: string | null }) {
  const team = useResource("team").data;
  const space = useSpace(), spaceId = space.id, zone = useZone();
  const chat = useChat(target), decisionsRead = useResource("decisions"), decisions = decisionsRead.data, link = useLink();
  const trust = useTrust(decisionsRead), unread = trust === "old";
  const name = `${spaceId}:${chatDraftKey(target)}`;
  const list = useRef<LongList<Row>>(null), [following, setFollowing] = useState(true);
  /** The last row there was when the person turned away from the end: what stands after it is new to them. */
  const turnedAt = useRef<string | null>(null);
  const [, setVersion] = useState(0), redraw = useCallback(() => setVersion(value => value + 1), []);
  const view = chat.data, segments = view?.segments ?? [], last = segments.at(-1);
  const changed = useMemo(() => changedIn(view?.segments ?? []), [view?.segments]);

  // ---- What waits for the person, and what was answered -----------------------------------------------------------------------------------
  const mine = useMemo(() => new Set(who.sessionIds), [who.sessionIds]);
  const pending = useMemo<Pending[]>(() => {
    if (!decisions) return [];
    const open = stillWaiting(decisions, new Date());
    return [
      ...(open.sessionQuestions ?? []).filter(question => mine.has(question.sessionId) && question.questions.length > 0).map(question => ({ kind: "turn" as const, question })),
      ...open.items.flatMap(item => item.kind === "decision_request" && item.sessionId && mine.has(item.sessionId) ? [{ kind: "decision" as const, item }] : []),
    ];
  }, [decisions, mine]);
  const asks = sessionsWaitingForYou(decisions), waiting = who.sessionIds.some(id => asks.has(id));
  const memo = kept(name);
  const { attach, askAbout } = usePointing(name, composer?.attach);
  const current = view?.segments.at(-1)?.sessionKey;
  const sessionId = current?.startsWith("owned:") ? current.slice("owned:".length) : null;
  const late = useElsewhere();
  // What a Turn asked and was told is kept by the service: it is there after a restart too.
  const inputs = useResourceIf("inputs", sessionId).data;
  const receipts = useMemo(() => {
    const closed = (decisions?.recentlyAnswered ?? []).filter((item: ClosedDecision) => item.sessionId && mine.has(item.sessionId))
      .map(item => ({ id: item.id, at: item.at, question: item.title, answer: item.answer ?? "" }));
    const listed = new Set(closed.map(item => item.id));
    const saved = [...closed, ...answeredInputs(inputs ?? []).filter(item => !listed.has(item.id))];
    const known = new Set(saved.map(item => item.id)), still = new Set(pending.map(pendingId));
    const tooLate = new Set(late.filter(item => item.spaceId === spaceId).map(item => item.id));
    return [...saved.map(item => tooLate.has(item.id) ? { ...item, answer: `已经定了：${item.answer}` } : item), ...memo.receipts.filter(item => !known.has(item.id) && !still.has(item.id))];
  }, [decisions, inputs, mine, pending, memo, memo.receipts.length, late, spaceId]);

  // Of its own Turn's questions only: a decision answered beside a Turn that goes on was not waited for.
  const answeredAt = (inputs ?? []).reduce((last, input) => input.response && !input.response.by ? Math.max(last, Date.parse(input.response.savedAt) || 0) : last, 0);

  // ---- The rows ------------------------------------------------------------------------------------------------------------------------------
  const builder = useRef(rowBuilder());
  // With no connection nothing is known to be going on.
  const offline = useOffline(chat);
  // Only a reading that says no takes the box away: one saved before this was read says nothing.
  const maySpeak = useResource("me").data?.mayMessage !== false;
  // The list of one's own Sessions is read a moment after a Turn of theirs is done: with helpers still at work, it is those that go on by then.
  const busy = view?.session === "working" && !(who.own?.helpers && doneIn(last));
  const waitsToTry = !offline && !!who.retryAt && (view?.session ?? who.state) === "idle";
  const running = last?.turns.findLast(turn => turn.state === "running") ?? null;
  const { stop: stopping, byYou } = useStop(sessionId, busy, running && { id: running.id, runId: running.origin?.kind === "run" ? running.origin.id : undefined }, who.own);
  const openChanges = useContext(OpenFile);
  // One of one's own is known by its page: while it is being made the conversation has not said which Session it reaches.
  const taking = useTakeBack(who.own ? who.sessionIds[0] ?? null : sessionId, first, view && !offline ? busy : null);
  // Helpers it opened go on after its Turn. Until the conversation is read it is not known whether that is over.
  const helped = !!who.own?.helpers && !!view && !offline;
  // Stopping needs the right to decide on a Session, and for this one the grant to run it, which only the service knows.
  const mayDecide = useResource("me").data?.mayRelease === true, { data: recovery, readAt: recoveryAt } = useResourceIf("recovery", sessionId), refused = recovery?.mayInterrupt === false;
  // One press with two buttons, under the head and in the box: only while the conversation is read, which says what there is to stop.
  const stops = (busy || helped) && mayDecide && !refused && !offline ? stopping : undefined;
  // Their own words, not yet read: taken back with the right to speak, which is what said them.
  const takes = (taking.offered || taking.going) && maySpeak && !offline ? { phase: taking.going ? "stopping" as const : "ready" as const, trouble: null, helpers: false, press: taking.press } : undefined;
  const stoppedIds = [...byYou].join();
  // A Turn that asked waits for the answer: nothing is being done.
  const blockedOnYou = pending.some(item => item.kind === "turn");
  // The conversation knows first that a Turn is over.
  const now = { state: view?.session ?? who.state, troubles: who.troubles };
  // Done is said once the service has said that nothing waits, and at once: that the Session itself is idle can be heard a moment later.
  const rests = !offline && trust === "fresh" && (busy || view?.session === "idle") && !waitsToTry && !pending.length && !view?.outgoing.length;
  // Words on their way and not known to be queued are put above the Turn they begin.
  const going = (view?.outgoing ?? []).filter(item => !item.other && (item.state === "sending" || item.state === "waiting" && !item.error));
  const built = builder.current(segments, memo, marks?.length ? [...receipts, ...marks] : receipts, busy && !blockedOnYou && !offline, !!view && view.older !== "end", zone, rests,
    // Not under words that are about to begin a Turn, nor beside a question: 环环 is with that.
    helped && !pending.length && !going.length);
  for (const item of going) if (!memo.sentAt.has(item.operationId)) memo.sentAt.set(item.operationId, { turns: new Set(segments.flatMap(segment => segment.turns.map(turn => turn.id))), idle: !busy });
  const { rows, left } = placeSending(built, new Map(segments.flatMap(segment => segment.turns.map(turn => [turn.id, turn] as const))), going.map(message => ({ message, at: memo.sentAt.get(message.operationId)! })));
  const placed = new Set(going.filter(item => !left.includes(item)).map(item => item.operationId));
  const places = usePlaces(view, placed);
  // What reading further up changes, whatever row happens to be on top.
  const startKey = `${segments.length}:${segments[0]?.sessionKey}:${segments[0]?.entries[0]?.id}`;
  const stop = lastStop(rows), latestFailure = !busy ? stop?.id ?? null : null, failure = !busy ? stop : null;
  // After a failed Turn the service holds the Session until a person releases it: only a queued message is taken meanwhile.
  const halted = stoppedWork(rows, stop, !!view && view.older !== "end");
  const hold = useHold(target, sessionId, view?.session === "blocked", halted, waitingWords(rows, view?.outgoing ?? []), !!halted && byYou.has(halted.turnId));
  // What a button says in this chat, as if typed. Either button of a stopped Turn's card takes the place of the go on still owed after a release.
  const say = useCallback(async (content: string) => {
    if (sessionId) saidGoOn(spaceId, sessionId);
    const reply = await ask("chat.send", { spaceId, target, content });
    return reply.ok ? null : reply.error;
  }, [spaceId, target, sessionId]);
  const pressed = useRef<Pressed | null>(null), waitingOwn = ownWaiting(rows, view?.outgoing ?? [], space.actorId);
  if (stopping.phase !== "ready" && !stopping.helpers) pressed.current ??= { waited: new Set(waitingOwn.map(item => item.id)), run: false };
  // Its Turn is over, and what the service says of the stop is read a moment later: until then the line stays as it was.
  else if (!failure || !byYou.has(failure.turn.id) || hold && hold.state !== "unread") pressed.current = null;
  // That it is a Task's run can be read a moment after the press.
  if (pressed.current && running?.origin?.kind === "run") pressed.current.run = true;
  const halting = pressed.current ? whileStopping(pressed.current, waitingOwn) : busy ? null : whileStopped(hold, recoveryAt, waitingOwn, !footer && maySpeak);
  // Tried again by itself: said on the card, so not on the line of the words above it, where the service said when. Once that time has passed, what
  // came of it is not heard yet.
  useUntil(failure?.retryAt ?? undefined);
  const elsewhere = useOtherAccount(sessionId, hold?.pausedFor === "quota"), letGo = useLetGo(sessionId, !!failure && view?.session !== "blocked" && letGoSince(recovery?.gate, failure.turn.completedAt));
  const card = cardOf(hold, failure, !!failure && byYou.has(failure.turn.id), !!recovery?.halted, triesAt(failure?.retryAt ?? undefined, zone) ?? "", { elsewhere, letGo });
  const told = failure?.retryAt && !hold ? failure.again : null;
  const { go, another } = useGo(card, hold, failure?.turn.id ?? "", [...places.values()], say);
  // Held with no stopped Turn to say it on: a card of its own says so.
  const alone = !failure && !busy && !!hold?.holds && hold.state !== "released";
  // One 环环 on the page: while it works it is in the line of the work, stopped it is on the card of the stop. What the card says is there to be
  // said long before the card is drawn, and longer; one that says it is coming back has no 环环.
  const yours = !offline && !((failure || alone) && hold?.state !== "resuming") && (blockedOnYou || !busy && pending.length > 0);
  // With a box there is the strip on it, and the latest stop is said there; without one, on its card in the conversation.
  const boxed = !footer && maySpeak;
  const latest: Latest | null = card && { hold, card, go, another };
  // Not said to be done under the card of a stop, which a later Turn that said nothing leaves the latest; nor while it is held or coming back: the gate
  // and how the Session is are read apart, and one can be behind the other.
  // What it had listed stays where it was said (board 145): the words above do not move as the card comes.
  const settled = failure || alone || hold?.state === "resuming" ? rows.flatMap((row): Row[] => row.kind === "working" && (row.state === "done" || !busy) ? [] : [row]) : rows;
  const listedRows = alone && !boxed ? withHeld(settled) : settled;
  // What it is doing stands on the box, not among the words: the line of it is taken out of the list, and the strip shows it.
  const work = listedRows.find((row): row is Extract<Row, { kind: "working" }> => row.kind === "working");
  const shown = work ? listedRows.filter(row => row !== work) : listedRows;
  // Pressed and not stood yet, and not heard to have failed: the strip says so, and the words do not say ahead of it that it has stopped.
  const halts = stopping.phase !== "ready" && !stopping.trouble && !offline;
  // The strip says the stop, unless it stands still for an answer.
  const stopped = boxed && !yours && !busy && (failure || alone) ? latest : null;
  // ---- The helpers it opened -----------------------------------------------------------------------------------------------------------------
  const turnAt = running ?? last?.turns.find(turn => turn.id === last.entries.at(-1)?.turnId) ?? null;
  const listedHelpers = offline ? undefined : who.own?.list;
  // Once it goes on with what they answered the service lists them no longer: their lines are kept here until that Turn is over.
  const carries = !!last && goingOn(last.entries) && !doneIn(last);
  if (listedHelpers?.length) memo.helpers = { list: listedHelpers, turn: turnAt?.id ?? null };
  else if (!offline && !carries && !(!running && turnAt?.id === memo.helpers?.turn)) delete memo.helpers;
  const atHelpers = !!listedHelpers?.some(one => one.state === "working") && !going.length && !pending.length;
  // The service's words to have it go on are on their way. Not of words that something holds back, and offline nothing is on its way.
  const handing = !offline && !running && !!last?.entries.some(item => byService(item) && item.state === "pending" && item.outcome !== "cancelled" && !item.blockedCode && !item.blockedReason);
  const after = view && !busy && !running && !going.length && !view.outgoing.some(item => !item.other) ? afterHelpers(listedHelpers ?? [], turnAt, last?.entries ?? [], Date.now()) : null;
  useUntil(after?.is === "coming" ? new Date(after.until).toISOString() : undefined);
  const more = useGo(after?.is === "yours" ? goOnCard : null, null, turnAt?.id ?? "", noLine, say);
  const helperList = !offline && (atHelpers || after || handing || running && carries) ? memo.helpers?.list : undefined;
  // The steps of the Turn under way, or of the one that ended last.
  const plan = (work || yours) && !after && !handing && turnAt ? last?.entries.findLast((item): item is WorkspaceRecord => item.kind === "plan" && item.turnId === turnAt.id && planOf(item.body).steps.length > 0) ?? null : null;
  const steps = plan ? planOf(plan.body).steps : null;
  // Seen under way with nothing listed yet: the first list of it was then seen being written. Offline nothing is seen.
  if (running && !offline && !last?.entries.some(item => item.kind === "plan" && item.turnId === running.id)) memo.bare.add(running.id);
  if (plan && steps) memo.times.set(plan.id, timeSteps(memo.times.get(plan.id) ?? (memo.bare.has(plan.turnId!) ? { words: [], state: [], from: [], ms: [] } : undefined), steps, Date.parse(plan.observedAt)));
  // Where there is nothing to say of its work, the strip stands all the same, and says whose turn it is. It is the person's only where that is known:
  // not before the conversation is read, not while words of theirs are on the way or wait, nor while the service sets it going again by itself.
  const comesBack = !busy && (hold?.state === "resuming" || waitsToTry && !waiting);
  const idle = (state: AtWork["state"], doing: string): AtWork => ({ state, doing, target: "", since: null });
  // Of one that is stopped or cannot be told the head's word for it stands.
  const prFailed = !busy && (!view?.session || view.session === "idle") ? notOpened(who.own?.prFailed) : null;
  const atWork = ((): AtWork => {
    if (taking.going) return taking.going === "back" ? idle("writing", "正在撤回") : idle("stopping", "正在停");
    // There is nothing of a Turn to say of one not made yet.
    if (making) return offline ? idle("done", "连不上服务") : idle("writing", "正在准备");
    // Said at once, whatever it was at.
    if (halts) return idle("stopping", "正在停");
    if (yours) return idle("waiting", "等你定");
    // They are over and it has not said so: not done, whatever the conversation says of its last Turn.
    if (after?.is === "yours") return idle("waiting", `${overWords(helperList)}，等你说一句`);
    if (after || handing) return idle("writing", `${overWords(helperList)}，在接着做`);
    // With no step under way to name, what is waited for is the helpers.
    if (atHelpers && (!running || !steps)) return idle("command", `等 ${listedHelpers!.length} 个帮手`);
    // Another AI looks at what it changed, or found something: that is what comes next, not that it is done. What did not get done is said before it.
    const looked = !offline && !busy ? lookedAtWork(who.own?.review) : null;
    // Asked for and not there: nothing is said to be done over that.
    // The wait for an answer is not thinking: after one, the thought is timed from it (board 145).
    if (work && !(prFailed && work.state === "done")) return looked && work.state === "done" ? looked
      : { ...work, ...work.state === "thinking" && work.since !== null && Date.parse(work.since) < answeredAt && { since: new Date(answeredAt).toISOString() }, timed: true };
    if (offline) return idle("done", "连不上服务");
    if (!view) return idle("done", chat.freshness === "failed" ? "对话读不到" : "正在读");
    // Words of theirs that wait. They are said to be queued only where that is known, not of one that is only saved. Let go with nothing waiting and
    // no Turn to go on with, it is theirs to speak: nothing is sent for them.
    const own = view.outgoing.filter(item => !item.other), released = hold?.state === "released", queued = own.some(item => item.state === "waiting");
    const saved = !!last?.entries.some(item => item.kind === "message" && item.role === "input" && item.state === "pending");
    if (going.length || saved || released && queued) return idle("writing", "等它接手");
    // In the head's words. When it tries again is said there, and only on the way over it.
    if (comesBack) return idle("writing", "正在接上");
    if (own.some(item => item.state === "unconfirmed")) return idle("done", "这句还没确认发到");
    if (queued) return idle("done", "话排着");
    if (prFailed) return { ...idle("done", prFailed), amiss: true };
    if (looked && (!view.session || view.session === "idle")) return looked;
    if (released) return idle("done", "等你开口");
    // In the words the head has for it.
    return !view.session || view.session === "idle" ? idle("done", "等你开口") : idle(view.session === "working" || view.session === "starting" ? "writing" : "done", sessionStates[view.session].word);
  })();
  // What stands under the title while helpers are at work: how many there are and how many have answered.
  const tally = !atHelpers || yours ? null : `${running && steps ? `${listedHelpers!.length} 个帮手，` : ""}交了 ${handedIn(listedHelpers!)} 个`;
  const barPlan = plan?.id ?? null;

  // ---- The one sentence of the strip's second line -----------------------------------------------------------------------------------------
  // What the box could not send or stop, then a press that did not go through, then what is not known.
  const [boxSaid, setBoxSaid] = useState<Line | null>(null);
  const refusedGo = !stopped && go?.trouble || more.go?.trouble;
  const said: Line | null = taking.trouble ? { words: taking.trouble, tone: "bad" } : boxSaid?.tone === "bad" ? boxSaid : refusedGo ? { words: refusedGo, tone: refusedGo === unheard ? "unsure" : "bad" }
    // Offline is told at the head. Without the reading, a question of its Turns could be waiting and nothing on this page would say so.
    : boxSaid ?? (unread && !making && !offline && !stopped?.card.line && (atWork.state !== "waiting" || atWork.sub !== undefined) ? { words: "没读到它有没有在问你", tone: "quiet" } : null);
  const actions = useMemo<ChatActions>(() => ({
    barPlan,
    showPlan: () => { kept(name).open = new Set(kept(name).open).add("plan-bar"); redraw(); },
    spaceId, me: space.actorId, offline, held: view?.session === "blocked", sessionId, byYou, releasable: hold?.state === "ready", boxed: !footer && maySpeak, ownStop: hold?.state === "words", halting, told,
    toggle: id => {
      const open = new Set(kept(name).open);
      // What a closed step held is let go: it is read again if it is opened again.
      if (!open.delete(id)) open.add(id);
      else if (kept(name).details.has(id)) kept(name).details = new Map([...kept(name).details].filter(([key]) => key !== id));
      kept(name).open = open;
      redraw();
    },
    readDetail: (sessionKey, step: Step) => {
      const set = (detail: Detail) => { kept(name).details = new Map(kept(name).details).set(step.id, detail); redraw(); };
      const none = { input: null, output: null, error: null };
      if (!step.turnId || !step.nativeItemId) { set({ state: "failed", ...none, message: "这一步没有可读的内容。" }); return; }
      set({ state: "loading", ...none, message: null });
      void ask("chat.entry", { spaceId, sessionKey, turnId: step.turnId, nativeItemId: step.nativeItemId }).then(reply => {
        const detail = reply.ok && reply.value.kind === "tool" ? reply.value.detail : undefined;
        set(detail ? { state: "ready", input: detail.input, output: detail.output, error: detail.error, message: null }
          : { state: "failed", ...none, message: reply.ok ? "服务没有给出这一步的内容。" : reply.error.message });
      });
    },
    say,
    // With two seats of one role a Task does not say whose it is: the one being read, else nobody rather than the first.
    memberOfRole: roleId => { const of = team?.members.filter(item => item.roleId === roleId) ?? []; return who.roleId === roleId ? who : of.length === 1 ? of[0]! : null; },
    openMember: onOpenAgent,
    agentId: who.id, agentName: who.name, askAbout,
    openTask: taskId => onOpenTask && taskId !== taskHere ? () => onOpenTask(taskId) : null,
    withdraw: messageId => withdrawMessage(spaceId, messageId),
  }), [spaceId, space.actorId, name, target, sessionId, offline, view?.session, hold?.state, halting, told, !footer, maySpeak, say, redraw, team, onOpenAgent, onOpenTask, taskHere, who.id, who.name, stoppedIds, barPlan]);

  const render = (row: Row) => row.kind === "sending" ? <div className={column}><Outgoing message={row.message} target={target} begun releasable={hold?.state === "ready"} ownStop={hold?.state === "words"} halting={halting} onWithdrawn={withdrawn} /></div>
    // That it stopped is said once it has: not ahead of it, while the stop is on its way (board 145).
    : halts && (boxed || recovery?.gate?.phase !== "blocked") && row.id === stop?.id ? null : <RowView row={row} latest={row.id === latestFailure || row.kind === "held" ? latest : null} docked={stopped && row.id === latestFailure ? card : null} />;

  // A new question at the end is brought into sight only when the end was already in sight.
  const answered = (item: Pending, question: string, answer: string) => {
    kept(name).receipts = [...kept(name).receipts, { id: pendingId(item), at: new Date().toISOString(), question, answer }];
    redraw();
  };

  // Words the seat still kept are gone from the service's lists once withdrawn: their line is kept here, while the window lives.
  const withdrawn = (message: OutgoingMessage) => {
    kept(name).receipts = [...kept(name).receipts, { id: `withdrawn:${message.messageId}`, at: message.createdAt, question: message.content, answer: "", withdrawn: true }];
    redraw();
  };

  const outgoing = (view?.outgoing ?? []).filter(item => !placed.has(item.operationId));
  /** To the first thing it asks, whose ground lights up once. */
  const goToAsked = (event: MouseEvent) => {
    const card = event.currentTarget.closest("[data-chat]")?.querySelector<HTMLElement>('[aria-label="需要你选择"]');
    if (!card) return;
    card.scrollIntoView({ block: "center" });
    card.focus({ preventScroll: true });
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) card.animate([{ backgroundColor: "color-mix(in srgb, var(--warning) 30%, transparent)" }, {}], { duration: 600 });
  };
  const nothing = view && !alone && !listedRows.length && !pending.length && !outgoing.length;
  // What has come under the end since the person turned away from it; the lines between days and the like are not things said.
  const from = !following && turnedAt.current ? shown.findLastIndex(row => row.id === turnedAt.current) : -1;
  const fresh = from < 0 ? 0 : shown.slice(from + 1).filter(row => row.kind !== "day" && row.kind !== "gap" && row.kind !== "handover").length;

  // ---- Files let go over this half of the page go onto the box --------------------------------------------------------------------------------
  // Only words to a seat carry anything, and only where there is a box.
  // Not while it is being made: there is no Session to send a file up to yet.
  const carrying = "seatId" in target && !making && !footer && maySpeak ? target.seatId : null;
  const [dragging, setDragging] = useState(false);
  const holdsFiles = (event: DragEvent) => carrying !== null && event.dataTransfer.types.includes("Files");
  const over = (event: DragEvent) => {
    if (!holdsFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  const drop = {
    onDragEnter: over, onDragOver: over,
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); },
    onDrop: (event: DragEvent) => {
      if (!holdsFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      void HangingBox.of(spaceId, chatDraftKey(target), carrying!).offer(dropped(event.dataTransfer), { closed: offline ? "offline" : null, takesImages: view?.uploadsTo?.takesImages }, false);
    },
  };
  // Taken back, the words stand nowhere, and nothing is written in their place.
  const words = taking.gone ? <div className="flex-1" /> : opening;
  return (
    <ChatContext.Provider value={actions}><Changed.Provider value={changed}><Standing.Provider value={places}>
    <div ref={making ? land : undefined} data-chat="" className="flex min-h-0 flex-1 flex-col" {...drop}>
      {head({ offline, resuming: comesBack, retryAt: waitsToTry && !waiting ? who.retryAt : undefined, state: hold?.state === "words" ? "idle" : view?.session ?? who.state, stuck: circling(now, offline) !== null, asks: waiting, asked: pending[0] ? askedAbout(pending[0]) : "", stopped: blockedOnYou, entries: last?.entries ?? [], turns: last?.turns ?? [] })}
      <Troubles troubles={troublesNow(now, offline)} stop={stops} />
      {/* The conversation and the strip share what the head and the box leave: unfolded, the strip takes half of it at most. */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className={`relative flex min-h-0 flex-1 flex-col ${area}`}>
          {!making && <Trouble chat={chat} />}
          {/* Like the conversation, start at the end of the words and leave the line below in view. */}
          {making ? <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">{words}</div>
            : !view ? <Placeholder chat={chat} />
            : nothing ? words ?? <Empty words={maySpeak ? `跟${who.name}说第一句话` : "还没有对话"} />
            : <LongList ref={list} key={name} name={name} label="对话" items={shown} keyOf={keyOf} render={render} guess={52} className="flex flex-col pt-3"
                startKey={startKey} onNearStart={view.older === "more" ? () => void ask("chat.older", { spaceId, target }) : undefined}
                onFollowing={now => { turnedAt.current = now ? null : shown.at(-1)?.id ?? null; setFollowing(now); void ask("chat.away", { spaceId, target, away: !now }); }}
                before={<>
                  <div aria-hidden="true" className="grow" />
                  {view.older === "loading" && <p role="status" className="py-2 text-center text-label text-text-secondary">正在读更早的</p>}
                  {view.older === "paused" && <p className="py-2 text-center"><button type="button" className="rounded-sm text-label text-foreground hover:underline" onClick={() => void ask("chat.older", { spaceId, target })}>接着读更早的</button></p>}
                  {view.older === "failed" && <p className="py-2 text-center text-label text-text-secondary">更早的没有读到。
                    <button type="button" className="rounded-sm text-foreground hover:underline" onClick={() => void ask("chat.older", { spaceId, target })}>重试</button></p>}
                </>}
                after={(pending.length || outgoing.length) ? <div className={column}>
                  {pending.filter(item => !above?.has(pendingId(item))).map(item => <Question key={pendingId(item)} pending={item} talkTo={item.kind === "decision" && item.item.sessionId === sessionId ? target : undefined} online={link.state === "online"} onAnswered={(question, answer) => answered(item, question, answer)} />)}
                  {outgoing.map(message => <Outgoing key={message.messageId} message={message} target={target} releasable={hold?.state === "ready"} ownStop={hold?.state === "words"} halting={halting} onWithdrawn={withdrawn} />)}
                </div> : null} />}
          {!following && <button type="button" onClick={() => list.current?.toEnd()}
            className="appear absolute bottom-2 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-raised px-3 text-label hover:bg-selected">
            <ArrowDown size={16} aria-hidden="true" />{fresh ? `新的 ${fresh} 条` : "回到最新"}
          </button>}
          <Picked />
        </div>
        {boxed && (stopped ? <Stopped key={failure?.turn.id ?? "held"} row={failure} latest={stopped} said={said} note={note} halting={halts && stopping.phase === "stopping"} folded={memo.open.has(`folded:${failure?.turn.id}`)} fold={() => actions.toggle(`folded:${failure?.turn.id}`)} />
          : <PlanBar key={name} at={atWork} plan={plan ? { steps: steps!, times: memo.times.get(plan.id)! } : null} asked={atWork.state === "waiting" && pending[0] ? askedAbout(pending[0]) : ""} said={said} note={atWork.state === "done" ? note : null}
            ask={pending.some(item => !above?.has(pendingId(item))) ? goToAsked : undefined} helpers={helperList} unlisted={!listedHelpers?.length} tally={tally} action={more.go ? <GoButton go={more.go} /> : atWork.amiss && openChanges ? <Button variant="secondary" size="compact" onClick={() => openChanges(null)}>看原因</Button>
              : atWork.state === "waiting" && atWork.sub !== undefined && openChanges && <Button variant="secondary" size="compact" onClick={() => openChanges(null)}>看改动</Button>}
            over={!running && atWork.state !== "done" && (atWork.state !== "waiting" || atWork.sub !== undefined)} open={memo.open.has("plan-bar")} toggle={() => actions.toggle("plan-bar")} />)}
        {!boxed && unread && !offline && <p role="status" className={`${column} pb-1.5 text-label text-text-secondary`}>没读到它有没有在问你</p>}
      </div>
      {footer ?? (maySpeak
        ? <Composer target={target} name={who.name} busy={!making && busy} hold={hold} stop={takes ?? (making ? undefined : stops)} stopSaid={taking.going === "back" ? "正在撤回" : undefined} stopping={stopping.phase !== "ready"} sessionId={sessionId} onSent={() => list.current?.toEnd()} onSaid={setBoxSaid} {...composer} attach={attach}
          carry={carrying ? { sessionId: view?.uploadsTo?.sessionId ?? null, takesImages: view?.uploadsTo?.takesImages, outgoing: view?.outgoing ?? [], dragging } : undefined} />
        : <p className={`${column} pb-4 text-body`}>你没有给它发话的权限。要发话，找项目管理员开。</p>)}
    </div>
    </Standing.Provider></Changed.Provider></ChatContext.Provider>
  );
}

/** The questions of its Turns that have an answer. One released without an answer chose nothing, and leaves no line. */
function answeredInputs(inputs: readonly NativeInputView[]): Receipt[] {
  return inputs.flatMap(input => {
    const said = input.response && !input.response.by ? input.questions.flatMap(question => input.response!.answers[question.id] ?? []) : [];
    return said.length ? [{ id: input.id, at: input.response!.savedAt, question: input.questions.map(question => question.question).join(" / "), answer: said.map(withoutAdvice).join("、") }] : [];
  });
}

function Trouble({ chat }: { chat: Snapshot<ChatView> }) {
  const words = chat.freshness === "failed" ? chat.error?.message : null;
  return words ? <p role="alert" className={`${column} py-2 text-label text-text-secondary`}>{words}</p> : null;
}

function Placeholder({ chat }: { chat: Snapshot<ChatView> }) {
  if (chat.freshness === "saved") return <Empty words="离线，这一页还没读过" />;
  if (chat.freshness === "failed") return <Empty words="这段对话读不到" />;
  return (
    <div role="status" aria-label="正在读对话" className={`${column} flex flex-1 flex-col justify-end gap-4 pb-5`}>
      {[["ml-auto w-[320px]", "h-12"], ["w-3/4", "h-4"], ["w-2/3", "h-4"], ["ml-auto w-[240px]", "h-12"], ["w-4/5", "h-4"]].map(([width, height], index) =>
        <div key={index} className={`${width} ${height} rounded-md bg-selected`} />)}
    </div>
  );
}

/** The pictures and files that went with words still on their way, under them: each read from the Session it went up to. */
function carriedBy({ attachments }: OutgoingMessage, align: "start" | "end" = "start"): ReactNode {
  if (!attachments?.length) return null;
  return <Media sessionKey={`owned:${attachments[0]!.sessionId}`} align={align} media={attachments.map(item => ({ mediaId: item.mediaId, kind: item.kind, state: "stored",
    name: item.name, width: item.width, height: item.height, byteSize: item.byteSize, reason: null, sessionKey: `owned:${item.sessionId}` as const }))} />;
}
const sendStates: Record<Exclude<OutgoingMessage["state"], "waiting">, string> = { sending: "正在发", unconfirmed: "还没确认收到", refused: "没有发出去" };
/** `begun`: the Turn these words began is under way, so they are not waiting. */
function Outgoing({ message, target, begun = false, releasable, ownStop, halting: stopSays, onWithdrawn }: {
  message: OutgoingMessage; target: ChatTarget; begun?: boolean; releasable: boolean; ownStop: boolean; halting: string | null; onWithdrawn: (message: OutgoingMessage) => void;
}) {
  const { id: spaceId } = useSpace(), { operationId, messageId, state } = message;
  const places = useContext(Standing), rise = useRise(message.other ? null : { operationId });
  // "Sending" is said only when it takes a moment.
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSlow(true), 1200); return () => clearTimeout(timer); }, []);
  const late = useLate(unsaidWait);
  const action = "rounded-sm px-1 text-foreground hover:underline";
  // The service has the words and cannot say whether the agent got them: saying them again is the person's call, it may hear them twice.
  const unsure = state === "unconfirmed" && message.error?.code === "DELIVERY_UNCONFIRMED";
  // A saved reason reads "CODE: words": the words are for the person.
  const why = !message.error ? "" : state === "waiting" ? waitReason(message.error.code, message.error.message, releasable, ownStop) : state === "refused" ? refusalWords(message.error) : "";
  const halting = waitsForStop(message.error?.code, why) ? stopSays : null;
  // Queued when the service says why it waits, or when a moment has passed and nothing has begun on it: then it can be taken back.
  const unsaid = state === "waiting" && !message.error, waits = state === "waiting" && (!!message.error || !begun && late);
  const going = state === "sending" || unsaid && !waits;
  // What waits says its place in line.
  const inQueue = !going && state === "waiting" && !halting;
  const line = waitLine(places.get(messageId), message.error?.code, why);
  const status = unsure ? message.error!.message : halting && state === "waiting" ? halting : going ? sendStates.sending
    : state === "waiting" ? line.said : `${sendStates[state]}${why ? `：${why}` : ""}`;
  const hover = state === "waiting" && !halting ? line.unsaid || undefined : undefined;
  // Somebody else's words kept here are not drawn as one's own.
  if (message.other) return (
    <section aria-label="别人发来" className="my-2.5 overflow-hidden rounded-lg border border-border">
      <header className="flex items-center gap-2 border-b border-border bg-field px-3 py-1.5 text-label text-text-secondary"><CornerDownRight size={16} aria-hidden="true" />别人发来</header>
      {writtenFor(message.content) ? <div className="px-3"><ButtonSaid words={message.content} who="别人" at={message.createdAt} /></div>
        : <p className="select-text whitespace-pre-wrap px-3 py-2.5 leading-6">{message.content}</p>}
      {carriedBy(message)}
      <p role="status" title={hover} className={`px-3 pb-2 text-label ${state === "refused" ? "text-destructive" : "text-text-secondary"}`}>{status}{hover && <span className="sr-only">：{hover}</span>}</p>
    </section>
  );
  const below = <>{carriedBy(message, "end")}
      {!(begun && unsaid) && (!going || slow) && <p role="status" className={`flex items-center gap-2 text-label ${state === "refused" ? "text-destructive" : "text-text-secondary"}`}>
        {inQueue && <WayIcon way="queue" size={16} className="text-text-secondary" />}
        <span title={hover}>{status}{hover && <span className="sr-only">：{hover}</span>}</span>
        {(state === "refused" || state === "unconfirmed") && <button type="button" className={action} onClick={() => {
          const again = async () => (await ask("chat.retry", { spaceId, operationId })).ok;
          // Said anew under another operation: what waits to hear of this one is let go. The same operation again is still heard of.
          void (state === "refused" || unsure ? takingBack(spaceId, operationId, again) : again());
        }}>{unsure ? "再说一遍" : "再发一次"}</button>}
        {(state === "refused" || unsure) && <button type="button" className={action} onClick={() => void takingBack(spaceId, operationId, () => editMessage(spaceId, target, operationId, message.error ?? undefined))}>改一改</button>}
        {message.held && "seatId" in target ? <Withdraw className={action} run={async () => {
          const trouble = await withdrawHeld(spaceId, target.seatId, messageId);
          if (!trouble) onWithdrawn(message);
          return trouble;
        }} />
          : waits && (!("seatId" in target) || message.queued || unsaid) && <Withdraw className={action} run={() => withdrawMessage(spaceId, messageId)} />}
      </p>}</>;
  // What the service wrote at a button is no bubble while it waits either; what became of it stands under its line.
  if (writtenFor(message.content)) return <><ButtonSaid words={message.content} who="你" at={message.createdAt} />{below}</>;
  return (
    <Bubble {...(state === "refused" ? { tone: "failed" as const } : waits || state === "unconfirmed" ? { tone: "queued" as const } : {})} rise={rise}
      below={below}>
      <Said text={message.content} />
    </Bubble>
  );
}
