/**
 * 今天 (canvas boards Today and 79): what waits for the person first, answered where it is; then what went live today, what is being done, and
 * the goals. A block with no facts behind it is not drawn.
 */
import { useEffect, useState, useCallback, useLayoutEffect, useRef } from "react";
import { AlertTriangle, Check, CircleHelp } from "lucide-react";
import type { OpenWork } from "../../shared/resources";
import { askedNow, sessionsWaitingForYou, stillWaiting, type TeamMember } from "../../shared/team";
import { circling } from "../../shared/troubles";
import { sessionHasIt } from "../../shared/steps";
import { whoIs, yourSession } from "../../shared/who";
import { goalTitle, pileOf, placeNames } from "../../shared/goal-map";
import { carded, forThePerson } from "../../shared/waiting";
import { dayOf, everyMinute, headDate, turned } from "../../shared/day";
import type { Snapshot } from "../../shared/bridge";
import { ask, useLink, useListIf, useResource, useResources, useSpace, useZone } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import "./agent/agent.css";
import { colourOf, placeOf } from "./goals/look";
import { useStands } from "./goals/useStands";
import { notThere, useTrust } from "./trust";
import { maybeStuck, ownState, sessionStates, stateNow } from "../shell/state";
import { useElsewhere } from "./agent/elsewhere";
import { InlineCode } from "./agent/Markdown";
import { useHeld } from "./today/held";
import { askedOf, countable, progressOf, since, tasksUnread, waitingId, waitingInOrder } from "./today/order";
import { useWaitingTasks } from "./today/useWaitingTasks";
import { cameBack, leaveFor, leftAt } from "./today/returning";
import type { TaskRow } from "./today/TaskRows";
import { Doing, Section, Stale } from "./today/Work";
import { Reading } from "../shell/Reading";
import { Shipped, type ShippedItem } from "./today/Shipped";
import { useTaskDetails } from "./today/useTaskDetails";
import { newest } from "./task/model";
import { agentOf, answeredHere, forget, remember, seenAnswered, taskKey, useCards, Waiting } from "./today/Waiting";
import { unseen, useSlots, type Below } from "./today/slots";
import { StopCard, StoppedList, type Stuck } from "./today/Stopped";
import { useHeldAt, useStoppedTasks } from "./team/useFlow";
import { stoppedByYou, useStops } from "./today/useStops";

/** Redraws once a minute, for how long things have waited. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  return now;
}

/** Rows shown before "还有". The done ones are read one by one for what was seen of them and what could not be, so only those shown are. */
const doingShown = 8, doneShown = 24, saidShown = 3;

/** Under a list: opens the rows read and not shown, where they are. `more`: there are further ones that were not read. */
function More({ rest, more, open, onToggle }: { rest: number; more: boolean; open: boolean; onToggle: () => void }) {
  const press = "self-start text-label text-text-secondary underline-offset-4 hover:text-foreground hover:underline";
  return <>
    {rest > 0 && <button type="button" aria-expanded={open} onClick={onToggle} className={press}>{open ? "收起" : `还有 ${rest} 件`}</button>}
    {more && (open || rest <= 0) && <p className="text-label text-text-secondary">还有更多</p>}
  </>;
}

/** Never read and not going to be for now: without a word, the block would look like there is nothing. */
const missed = (read: Snapshot<unknown>): boolean => !read.data && (read.freshness === "failed" || read.freshness === "saved");
const Missed = ({ what = "没读到" }: { what?: string }) => <p role="status" className="text-label text-text-secondary">{what}</p>;
/** What is shown was read before, and reading it again failed. */
const stale = (read: Snapshot<unknown>): boolean => !!read.data && read.freshness === "failed";

/** A card's own session is named as a row of the team is; this begins its id, so that pressing it goes to the session. */
const ownCard = "own:";

export function TodayPage({ onOpenAgent, onOpenTask, onOpenSession }: { onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string) => void; onOpenSession: (sessionId: string) => void }) {
  const { id: spaceId, actorId } = useSpace();
  const decisions = useResource("decisions"), teamRead = useResource("team"), workRead = useResource("openWork"), closingsRead = useResource("closings");
  const goalsRead = useResource("goals"), stagesRead = useResource("stages"), milestonesRead = useResource("milestones"), mapRead = useResource("goalMap"), map = useStands(mapRead.data);
  const team = teamRead.data, work = workRead.data, closings = closingsRead.data, goals = goalsRead.data, stages = stagesRead.data, milestones = milestonesRead.data;
  // With no zone heard of, no day is called today.
  const now = useNow(), zone = useZone(), today = zone ? dayOf(now, zone) : null, countedTo = useHeldAt(now);
  const isToday = (at: string) => !!zone && dayOf(at, zone) === today;
  // What was read for another day says nothing about this one: read again when the day turns.
  // Asked again when the link comes back: a day that turned while offline has no event to say so.
  const past = turned(closings, now, zone), linked = useLink(), link = linked.state, keychain = linked.state === "connecting" && !!linked.keychain;
  // What was read by another zone says the zone itself may have changed since it was read: both are asked again.
  const rezoned = !!zone && [closings?.zone, mapRead.data?.timeZone].some(other => !!other && other !== zone);
  useEffect(() => { if (past) void ask("resource.refresh", { spaceId, ref: { name: "closings" } }); }, [past, today, link, spaceId]);
  useEffect(() => {
    if (rezoned) for (const name of ["zone", "goalMap", "closings"] as const) void ask("resource.refresh", { spaceId, ref: { name } });
  }, [rezoned, zone, link, spaceId]);

  const open = decisions.data ? stillWaiting(decisions.data, new Date(now)) : null, trust = useTrust(decisions);
  const waiting = open ? waitingInOrder(open) : [];
  const members = team?.members ?? [];
  // What one's own session asks stands here too, under its title.
  const ownOptions = useResource("ownOptions"), ownAllowed = ownOptions.data?.allowed === true;
  const ownAsking = useListIf("ownSessions", ownAllowed), ownTrust = useTrust(ownAsking);
  const memberOf = (sessionId: string): TeamMember | undefined => {
    const found = members.find(member => member.sessionIds.includes(sessionId));
    const own = found ? undefined : ownAsking.data?.find(item => item.sessionId === sessionId);
    return found ?? (own && { id: ownCard + own.id, name: own.title, roleId: "", chat: { seatId: own.seatId }, sessionId, state: own.activity, sessionIds: [sessionId] });
  };
  const openSpeaker = (id: string) => id.startsWith(ownCard) ? onOpenSession(id.slice(ownCard.length)) : onOpenAgent(id);
  // With two seats of one role a Task does not say whose it is: nobody is named rather than the first.
  const memberOfRole = (roleId: string): TeamMember | undefined => { const of = members.filter(member => member.roleId === roleId); return of.length === 1 ? of[0] : undefined; };
  const memberNamed = (name: string): TeamMember | undefined => { const of = members.filter(member => member.name === name); return of.length === 1 ? of[0] : undefined; };

  // The Tasks that wait, with those a decision or a question is listed for left out.
  const asked = useWaitingTasks(decisions, mapRead), askedIds = asked?.map(task => task.id) ?? [];
  // What stands under 等你, as a row or as the card of its question, is not listed or counted a second time. Only what stands there now:
  // the two readings may disagree for a while, and a Task must be in one place or the other.
  const asCard = carded(open), yours = new Set([...askedIds, ...(mapRead.data?.tasks ?? []).filter(task => forThePerson(task) && asCard.has(task.id)).map(task => task.id)]);
  const closed = closings && zone && !past ? closings : null;
  // Where a Task stands is the goal map's to say; of one done today, a map that does not yet have it closed is from before.
  const closedStanding = (id: string) => mapRead.data?.tasks.find(item => item.id === id && item.closed) ?? null;
  // 今天上线的: what stands as used since today, or was closed today and stands as used; then what was only closed today.
  const closedToday = new Set(closed?.tasks.map(task => task.id));
  const usedToday = (mapRead.data?.tasks ?? []).filter(task => task.place === "used" && (closedToday.has(task.id) || !!task.since && isToday(task.since)))
    .sort((a, b) => (a.since ?? "").localeCompare(b.since ?? ""));
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const onSeen = useCallback((id: string) => setSeen(before => before.has(id) ? before : new Set(before).add(id)), []);
  // Said not to have served since the map was read: it is not among what went live, and is being done again.
  const known = useTaskDetails(usedToday.map(task => task.id).filter(id => seen.has(id)));
  const live: ShippedItem[] = usedToday.filter(task => newest(known.get(task.id)?.completion?.liveUse?.records)?.result !== "bad")
    .map(task => ({ id: task.id, title: task.title, standing: task, used: true }));
  const liveIds = new Set(live.map(item => item.id));
  const shipped: ShippedItem[] = [...live, ...(closed?.tasks ?? []).filter(task => !liveIds.has(task.id))
    .map(task => ({ id: task.id, title: task.title, standing: closedStanding(task.id), used: false }))];
  // In use already, today or before, is not being done. One used today and then found not to serve is being done again.
  const placed = new Map(map?.tasks.map(task => [task.id, task]));
  const sentBack = new Set(usedToday.filter(task => !liveIds.has(task.id)).map(task => task.id));
  const inUse = (taskId: string) => liveIds.has(taskId) || placed.get(taskId)?.place === "used" && !sentBack.has(taskId);
  // In the piles 目标与任务 has them in (shared/piles.ts). One used today and then found not to serve is being done again, whatever the map still says.
  const pileHere = (id: string): "doing" | "waiting_other" | "rework" | "handed_over" | "stale" => {
    const at = placed.get(id), pile = at && !sentBack.has(id) ? pileOf(at) : "doing";
    return pile === "waiting_other" || pile === "rework" || pile === "handed_over" || pile === "stale" ? pile : "doing";
  };
  // Where 目标与任务 has it waiting, sent back or left alone it is listed though nobody began it: the two have the same Tasks under one name.
  const underWay = (work?.tasks ?? []).filter(task => (task.state === "in_progress" || ["waiting_other", "rework", "stale"].includes(pileHere(task.id))) && !yours.has(task.id) && !inUse(task.id));
  const inPile = (pile: ReturnType<typeof pileHere>) => underWay.filter(task => pileHere(task.id) === pile);
  const beingDone = inPile("doing"), others = inPile("waiting_other"), again = inPile("rework"), handed = inPile("handed_over");
  // The longest left alone first.
  const atRest = inPile("stale").sort((a, b) => (a.at?.since ?? "").localeCompare(b.at?.since ?? ""));
  const [allDoing, setAllDoing] = useState(() => leftAt(spaceId)?.doing?.all ?? false), [openRest, setOpenRest] = useState(() => leftAt(spaceId)?.doing?.stale ?? false), [allDone, setAllDone] = useState(() => leftAt(spaceId)?.shipped?.all ?? false), [allSaid, setAllSaid] = useState(false);
  const shippedShown = allDone ? shipped : shipped.slice(0, doneShown);
  const details = useTaskDetails([...new Set([...underWay.slice(0, doingShown).map(task => task.id), ...seen])]);
  const mapTrust = useTrust(mapRead), unread = tasksUnread(mapRead, mapTrust === "old");
  // Come back from a Task opened here: the page as far down as it was, and that Task's row where it was, even if it no longer waits.
  const [left, setLeft] = useState(() => leftAt(spaceId)), scroll = useRef<HTMLDivElement>(null), restored = useRef(false);
  const departed = !!left && !left.shipped && !left.doing && !!asked && !!mapRead.data && !askedIds.includes(left.taskId);
  const rowIds = departed ? [...askedIds.slice(0, left.index), left.taskId, ...askedIds.slice(left.index)] : askedIds;
  useEffect(() => cameBack(spaceId), [spaceId]);
  // A number is given only when everything it counts was read.
  const workWhole = !!work && !work.more && !!team && workRead.freshness !== "failed" && teamRead.freshness !== "failed";
  // What is used and still open is read off the goal map, so the count of what went live rests on both.
  const doneWhole = !!closed && !closed.more && closingsRead.freshness !== "failed" && !!mapRead.data && !mapRead.data.truncated && mapTrust !== "old";
  // A day that turned without a connection, or with the new day unreadable: the block stays and says so.
  const workMissed = missed(workRead) || missed(teamRead), closedMissed = missed(closingsRead) || past && (closingsRead.freshness === "failed" || closingsRead.freshness === "saved");
  const workOld = stale(workRead) || stale(teamRead), closedOld = !!closed && stale(closingsRead);
  const shippedMissed = closedMissed || missed(mapRead), shippedOld = closedOld || stale(mapRead), shippedMore = closed?.more === true || mapRead.data?.truncated === true;
  const { stops, released } = useStops();
  // What was answered or released here keeps its place for a while; what stays of it is remembered for the rest of the day.
  const keep = (id: string, below: Below) => remember(spaceId, { id, ...below, at: Date.now() });
  const answeredSeen = (id: string) => seenAnswered(decisions.data, id);
  const releasedSeen = (id: string, name: string) => released(id.split(":")[1]!) ? { line: `${name}接着做了`, below: { question: name, answer: "接着做了" } } : unseen;
  const back = (id: string) => forget(spaceId, id);
  const asks = useSlots(new Set(waiting.map(waitingId)), !!open, answeredSeen, keep, back);
  const releases = useSlots(new Set(stops.map(stop => stop.id)), !!team, (id, { question }) => releasedSeen(id, question), keep, back,
    id => stops.some(stop => stop.id !== id && stop.id.startsWith(agentOf(id))));
  const [among, region] = useHeld();
  const holding = asks.pinned().length + releases.pinned().length > 0;
  // Those the person can set going wait for them; the others are only said to stand.
  const ready = stops.filter(stop => stop.member.chat && (stop.state === "ready" || releases.pin(stop.id))), standing = stops.filter(stop => !ready.includes(stop));
  // Works and gets nowhere: said with those that stand, though it can only be stopped, not set going.
  const offline = link === "offline" || link === "stopped";
  // One whose Turn asked the person something waits for them: it stands under 等你 with its question, once.
  const asking = new Set(open ? askedNow(open).map(question => question.sessionId) : []);
  const stuck = members.flatMap((member): Stuck[] => { const trouble = member.sessionId && asking.has(member.sessionId) ? null : circling(member, offline); return trouble ? [{ member, since: trouble.since, words: trouble.words, percent: trouble.percent }] : []; });
  // What stands with somebody who is stopped is not being done, whatever the Task says.
  const { held, among: meant } = useStoppedTasks(now);
  // A role all of whose agents are stopped: what is not with one of them says whom it waits for.
  const stoppedRole = (roleId: string | null) => { const of = members.filter(member => member.roleId === roleId); return of.length > 0 && of.every(member => stops.some(stop => stop.member.id === member.id)); };
  /**
   * Who has it: of what is being made, whose turn it is; of what waits to be tried, who had it before. From there on the row does not say. A Session
   * of one's own is nobody of the team (`yourSession`): one it was given to, or one that took it without being given it, which leaves it at work
   * though nobody is given it. `working`: what the goal map says of that. Only the project's owner has Sessions of their own: to anybody else
   * nobody is named for it (`"nobody"`), neither a Session nor the one who stands.
   */
  const holderOf = (at: OpenWork["tasks"][number]["at"] | undefined, working: boolean | undefined): TeamMember | typeof yourSession | "nobody" | undefined => {
    const id = at?.has ?? (at?.step === "做" ? at.by : at?.step === "试" ? at.from : null), of = members.filter(member => !!id && (member.sessionIds.includes(id) || member.roleId === id));
    if (at && sessionHasIt(at, working)) return ownAllowed ? yourSession : "nobody";
    if (of.length === 1) return of[0];
    return !!id && whoIs(meant, id)?.name === yourSession ? yourSession : undefined;
  };
  // One's own Sessions at work stand there too: with only those running, the page said nothing was being done. Each as the side words it, so the
  // two never differ: one that waits for the person is not at work. One the person stopped stands there too, and says so.
  const waitedOn = sessionsWaitingForYou(decisions.data);
  const halted = useResources("recovery", (ownAsking.data ?? []).filter(item => item.state === "open" && item.activity === "blocked").map(item => item.sessionId));
  const atWork = (ownAsking.data ?? []).flatMap(item => {
    if (item.state !== "open") return [];
    const asks = item.waitingYou || waitedOn.has(item.sessionId) || item.work?.step === "asks_owner";
    // One the person stopped rests until they say something: listed so that it is not lost, and not among what waits for them.
    // It has stopped once the helpers it opened have: until then it is as the side has it.
    const rests = !asks && stoppedByYou(item.activity, halted.get(item.sessionId)), activity = rests ? "idle" : item.activity;
    if (rests && !item.helpersAtWork) return [{ item, id: item.id, title: item.title, word: "你让它停下了", dot: "bg-idle", stuck: false, rests: true, saidAt: item.lastAt }];
    if (activity !== "working" && !(item.helpersAtWork && activity === "idle")) return [];
    const said = ownState({ ...item, activity }, asks, offline, "");
    const stuck = said.side === maybeStuck.word;
    return stuck || said.side === stateNow("working", offline).word ? [{ item, id: item.id, title: item.title, word: said.side, dot: said.dot, stuck, rests: false, saidAt: item.lastAt }] : [];
  });
  // The number is that of the ones the side writes 在做. One whose Task is listed stands in the list as that Task, and not a second time.
  const runningSessions = atWork.filter(one => one.word === sessionStates.working.word).length;
  const listed = new Set(underWay.map(task => task.id)), hadBy = new Set(underWay.map(task => task.at?.has ?? (task.at?.step === "做" ? task.at.by : task.at?.step === "试" ? task.at.from : null)));
  // One that rests stands there whatever its Task says: the line of a Task has no words for a stop by the person.
  const sessions = atWork.filter(({ item, rests }) => rests || !(item.work?.taskId && listed.has(item.work.taskId)) && !hadBy.has(item.sessionId));
  // How many run is said only of a list that is read and not from before, or where it is known that there are none to read.
  const sessionsKnown = ownAllowed ? !!ownAsking.data && ownTrust !== "old" && !offline : ownOptions.data?.allowed === false || notThere(ownOptions);
  const ownMissed = ownAllowed && missed(ownAsking), ownOld = ownAllowed && stale(ownAsking);
  // Beside the heading the number is written only where it is that of the lines under it; the top says it either way.
  // It rests on where each stands: no number unless the goal map was read whole and not from before. A service that has none counts them all.
  const doingWhole = workWhole && (mapRead.data ? !mapRead.data.truncated && mapTrust !== "old" : notThere(mapRead));
  // 在做 is the pile 目标与任务 has under that name; what waits for the person stands under 等你.
  const doing = beingDone.filter(task => !asCard.has(task.id) && placed.get(task.id)?.place !== "waiting_you").length;
  const teamTrust = useTrust(teamRead);
  // What was decided today, once each: what the service lists, what was done here that it does not list, and what was answered too late here.
  // One still standing as a line among the cards is not said again down here.
  const answeredToday = decisions.data?.recentlyAnswered?.filter(item => isToday(item.at));
  const late = useElsewhere().filter(item => item.spaceId === spaceId);
  const said = new Map<string, { id: string; title: string; answer: string; at: number }>();
  for (const item of answeredToday ?? []) said.set(item.id, { id: item.id, title: item.title, answer: item.answer ?? "", at: Date.parse(item.at) });
  for (const item of answeredHere(spaceId)) if (!said.has(item.id) && zone && dayOf(item.at, zone) === today) said.set(item.id, { id: item.id, title: item.question, answer: item.answer, at: item.at });
  for (const item of late) if (zone && dayOf(item.at, zone) === today) said.set(item.id, { id: item.id, title: item.title, answer: `已经定了：${item.answer}`, at: item.at });
  const cards = useCards(waiting, asks, ready, stops.filter(stop => stop.member.chat), releases, among, rowIds.map(taskKey));
  // A row that says where its Task went stays long enough to be read, and while the person is among the cards.
  useEffect(() => {
    if (!departed || among) return undefined;
    const timer = setTimeout(() => setLeft(null), 4_000);
    return () => clearTimeout(timer);
  }, [departed, among]);
  // Once the person has done something here, nothing is moved or taken from under their hands.
  useEffect(() => {
    const theirs = () => { restored.current = true; }, types = ["wheel", "pointerdown", "keydown"] as const;
    for (const type of types) window.addEventListener(type, theirs, { capture: true, passive: true });
    return () => { for (const type of types) window.removeEventListener(type, theirs, { capture: true }); };
  }, []);
  // Once, when there is something to scroll: the lists come from what was read before, a moment after the page.
  useLayoutEffect(() => {
    const page = scroll.current;
    if (restored.current || !left || !page) return;
    if (left.doing) {
      // What stands above these rows comes with the decisions and the map and pushes them down: waited for, as the rows themselves are.
      if ([decisions, mapRead, workRead].some(read => !read.data && read.freshness === "checking")) return;
      // Behind 还有, or folded into 放着没动 by now: the list is opened.
      if (!openRest && atRest.some(task => task.id === left.taskId)) { setOpenRest(true); return; }
      if (!allDoing && [beingDone, others, again, handed].some(list => list.findIndex(task => task.id === left.taskId) >= doingShown)) { setAllDoing(true); return; }
      const row = page.querySelector<HTMLElement>(`[data-doing="${left.taskId}"]`);
      if (!row) {
        // Found not to be there once what lists it has been read again, nothing is moved.
        if (workRead.freshness !== "checking" && mapRead.freshness !== "checking") restored.current = true;
        return;
      }
      restored.current = true;
      page.scrollTop = left.top;
      row.scrollIntoView({ block: "nearest" });
      if (left.keyboard) row.focus({ preventScroll: true });
      return;
    }
    if (!left.shipped) {
      if (!open || !mapRead.data) return;
      restored.current = true;
      page.scrollTop = left.top;
      if (left.keyboard) page.querySelector<HTMLElement>(`[data-task="${left.taskId}"]`)?.focus({ preventScroll: true });
      return;
    }
    // A row of 今天上线的 needs neither the decisions nor the map to be read, only not to be on their way: what they bring stands above it.
    if ([decisions, mapRead, closingsRead].some(read => !read.data && read.freshness === "checking")) return;
    // Behind 还有 by now: the list is opened.
    if (!allDone && shipped.findIndex(item => item.id === left.taskId) >= doneShown) { setAllDone(true); return; }
    const row = page.querySelector<HTMLElement>(`[data-shipped="${left.taskId}"]`);
    if (!row) {
      // Waited for while what lists it is being read again; found not to be there, nothing is moved.
      if (!past && closingsRead.freshness !== "checking" && mapRead.freshness !== "checking") restored.current = true;
      return;
    }
    restored.current = true;
    page.scrollTop = left.top;
    // What stands above it may have grown or gone meanwhile: the row itself is what has to be in sight.
    row.scrollIntoView({ block: "nearest" });
    if (left.keyboard) row.focus({ preventScroll: true });
  });
  const taskRow = (key: string): TaskRow | null => {
    const id = key.slice("task:".length), task = map?.tasks.find(item => item.id === id), detail = details.get(id);
    if (!task) return { title: cards.titles.get(key) ?? "任务", asked: null, waited: "", gone: { place: null, words: "已经不在了" } };
    cards.titles.set(key, task.title);
    // Still waiting but not listed here: a decision about it is, and nothing more is said of it.
    const gone = askedIds.includes(id) ? null : forThePerson(task) ? { place: null, words: "" } : { place: colourOf(task), words: placeOf(task) };
    return { title: task.title, asked: detail ? askedOf(detail, actorId, task) : null, waited: task.since ? since(task.since, countedTo) : "", gone };
  };
  const openTask = (key: string, keyboard: boolean) => {
    const id = key.slice("task:".length);
    leaveFor(spaceId, { taskId: id, index: Math.max(0, rowIds.indexOf(id)), top: scroll.current?.scrollTop ?? 0, keyboard });
    onOpenTask(id);
  };
  const openDoing = (id: string, keyboard: boolean) => {
    leaveFor(spaceId, { taskId: id, index: -1, top: scroll.current?.scrollTop ?? 0, keyboard, doing: { all: allDoing, stale: openRest } });
    onOpenTask(id);
  };
  const openShipped = (id: string, keyboard: boolean) => {
    leaveFor(spaceId, { taskId: id, index: -1, top: scroll.current?.scrollTop ?? 0, keyboard, shipped: { all: allDone } });
    onOpenTask(id);
  };
  const above = new Set([...cards.standing, ...asks.pinned(), ...releases.pinned()]);
  const saidToday = [...said.values()].filter(item => !above.has(item.id)).sort((a, b) => b.at - a.at);
  const aims = goals?.items ?? [];
  // Goals stand beside the work; with no work to show they take the width instead of leaving half the page empty.
  const busy = underWay.length > 0 || sessions.length > 0 || work?.more === true || workMissed || workOld || ownMissed || ownOld;
  // 在做 counts Tasks alone, and Sessions are counted beside it: 0 is not written while one of them runs, or may.
  const numbers = [...doingWhole && (doing > 0 || sessionsKnown && atWork.every(one => one.rests)) ? [["在做", doing]] : [], ...sessionsKnown && runningSessions ? [["会话在做", runningSessions]] : [], ...doneWhole ? [["今天上线", shipped.length]] : [], ...answeredToday && zone ? [["今天定过", said.size]] : []] as Array<[string, number]>;
  // Nothing comes in above the cards while the person is among them.
  // The Tasks have to be read too, or be known not to be readable: then only the decisions and questions are said to be none.
  const nothingWaits = !!open && !!asked && !waiting.length && !rowIds.length && !ready.length && !holding && !among && trust === "fresh" && (mapRead.data ? mapTrust === "fresh" : !!unread);
  const shippedSide = shipped.length > 0 || shippedMore || shippedMissed || shippedOld;
  const busySide = busy || shippedSide || saidToday.length > 0;
  const aimsSide = aims.length > 0 || missed(goalsRead);
  const progressUnread = missed(stagesRead) || missed(milestonesRead);
  // Beside the heading: what the lines under it are, or nothing.
  const lines = beingDone.length, tasksSaid = doingWhole && doing && doing === lines ? doing : undefined;
  // It counts what is being done: one that rests is on its line only.
  const atIt = sessions.filter(one => !one.rests).length;
  const doingSaid = !atIt ? tasksSaid : !sessionsKnown ? undefined : !lines ? `${atIt} 个会话` : tasksSaid && `${tasksSaid} 件任务，${atIt} 个会话`;

  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="今天">{headDate(now, zone)}</PageHead>
      <div ref={scroll} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[1192px] flex-col gap-5 px-7 py-5">
          {/* "Nothing waits for you" only with everything known: who is stopped is part of that. */}
          {nothingWaits && teamTrust === "old" && <Missed what="停住的没读到" />}
          {nothingWaits && teamTrust === "fresh" && (
            <div role="status" className="appear flex items-center gap-4 rounded-lg border border-border bg-card px-5 py-6">
              {standing.length || stuck.length
                ? <>{standing.length
                    ? <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full border border-destructive text-destructive"><span className="size-2.5 rounded-full bg-destructive" /></span>
                    : <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full border border-line-strong text-text-secondary"><AlertTriangle size={16} /></span>}
                  <p className="text-heading">{[standing.length && `${standing.length} 个停住了`, stuck.length && `${stuck.length} 个可能卡住`].filter(Boolean).join("，")}</p></>
                : <><span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full border border-(--role-green) text-(--role-green)"><Check size={16} /></span>
                  <p className="text-heading">{unread ? "没有等你的决定和提问" : "没有等你的事"}</p></>}
              <dl className="ml-auto flex gap-8">
                {numbers.map(([name, count]) =>
                  <div key={name} className="flex flex-col items-end"><dt className="order-2 text-caption text-muted-foreground">{name}</dt><dd className="text-heading tabular-nums">{count}</dd></div>)}
              </dl>
            </div>
          )}
          <Waiting cards={cards} region={region}
            renderStop={stop => <StopCard stop={stop} chat={stop.member.chat!} slots={releases} onOpenAgent={onOpenAgent} />}
            said={new Map(late.map(item => [item.id, item.answer]))}
            gone={(id, name) => (id.startsWith("stop:") ? releasedSeen(id, name) : answeredSeen(id)).line}
            now={countedTo} memberOf={memberOf} onOpenAgent={openSpeaker}
            tasks={{ row: taskRow, waiting: askedIds.length, counted: countable(decisions.data, asked, mapRead, { decisions: trust === "old", map: mapTrust === "old" }), onOpen: openTask, onSeen: key => onSeen(key.slice("task:".length)) }} />
          {/* Below the cards, so that saying it moves none of them. */}
          {/* Nothing is read while the keychain keeps the client waiting: that is said in the place of how the reading stands. */}
          {keychain ? <p role="status">在等系统的钥匙串。弹出了框，点“始终允许”</p> : <>
            {!decisions.data && (decisions.freshness === "failed" || decisions.freshness === "saved"
              ? <p role="status">{decisions.freshness === "failed" ? rowIds.length ? "决定和提问没读到" : "没读到现在有没有等你的事" : "还没读过"}</p> : <Reading />)}
            {open && trust === "old" && <Missed what={waiting.length || rowIds.length ? "没读到最新的" : "没读到现在有没有等你的事"} />}
            {open && !waiting.length && trust === "unknown" && <Reading />}
          </>}
          {/* Old for both is said once, above. */}
          {unread && !(trust === "old" && mapRead.data) && <Missed what={mapRead.data?.truncated && mapTrust !== "old" && !waiting.length && !rowIds.length ? "任务没列全" : unread} />}
          {standing.length + stuck.length > 0 && <Section name="停住了"><StoppedList stuck={stuck} stops={standing} onOpenAgent={onOpenAgent} /></Section>}
          <div className={`grid items-start gap-5 ${aimsSide && busySide ? "min-[1100px]:grid-cols-[minmax(0,1fr)_372px]" : ""}`}>
            {busySide && <div className="flex min-w-0 flex-col gap-5">
              {shippedSide && <Section name="今天上线的" count={doneWhole ? shipped.length : undefined}>
                {shipped.length > 0 && <Shipped items={shippedShown} details={details} now={now} onSeen={onSeen} onOpen={openShipped} />}
                {shippedMissed ? <Missed /> : shippedOld ? <Missed what="没读到最新的" /> : <More rest={shipped.length - doneShown} more={shippedMore} open={allDone} onToggle={() => setAllDone(value => !value)} />}
              </Section>}
              {busy && (() => {
                const rows = (tasks: typeof underWay, as?: "waiting" | "stale", own: typeof sessions = []) => <Doing as={as} memberNamed={memberNamed} sessions={own} onOpenSession={onOpenSession} tasks={tasks} offline={offline} onSeen={onSeen} onOpenTask={openDoing} details={details} map={map} asked={asCard} stuck={new Set(stuck.map(one => one.member.id))} now={now} waitedTo={countedTo} memberOfRole={memberOfRole} held={held} holderOf={holderOf} stoppedRole={stoppedRole} onOpenAgent={onOpenAgent} />;
                const cut = (tasks: typeof underWay) => allDoing ? tasks : tasks.slice(0, doingShown);
                const rest = (tasks: typeof underWay) => <More rest={tasks.length - doingShown} more={false} open={allDoing} onToggle={() => setAllDoing(value => !value)} />;
                const missedWork = workMissed || workOld;
                return <>
                  {(beingDone.length > 0 || sessions.length > 0 || !underWay.length || missedWork || ownMissed || ownOld || work?.more === true) && <Section name="正在做" count={doingSaid}>
                    {(beingDone.length > 0 || sessions.length > 0) && rows(cut(beingDone), undefined, sessions)}
                    {workMissed ? <Missed /> : workOld ? <Missed what="没读到最新的" /> : <More rest={beingDone.length - doingShown} more={work?.more === true} open={allDoing} onToggle={() => setAllDoing(value => !value)} />}
                    {ownMissed ? <Missed what="会话没读到" /> : ownOld && <Missed what="会话没读到最新的" />}
                  </Section>}
                  {others.length > 0 && <Section name="等别人" count={doingWhole ? others.length : undefined}>{rows(cut(others), "waiting")}{rest(others)}</Section>}
                  {again.length > 0 && <Section name="返工" count={doingWhole ? again.length : undefined}>{rows(cut(again))}{rest(again)}</Section>}
                  {/* 目标与任务 counts under this name those closed with no use of them as well: no number is given here. */}
                  {handed.length > 0 && <Section name={placeNames.handed_over}>{rows(cut(handed))}{rest(handed)}</Section>}
                  {atRest.length > 0 && <Stale count={doingWhole ? atRest.length : undefined} oldest={atRest[0]!.at?.since ? since(atRest[0]!.at.since, countedTo) : ""} open={openRest} onToggle={() => setOpenRest(value => !value)}>{rows(atRest, "stale")}</Stale>}
                </>;
              })()}
              {saidToday.length > 0 && <Section name="今天定过的" count={saidToday.length}>
                <ul className="overflow-hidden rounded-lg border border-border bg-card">
                  {(allSaid ? saidToday : saidToday.slice(0, saidShown)).map(item => (
                    <li key={item.id} className="flex min-h-12 items-center gap-3 border-t border-border px-3.5 first:border-t-0">
                      <span className="min-w-0 flex-1 truncate text-text-secondary">{item.id.startsWith("stop:") ? item.title : <InlineCode source={item.title} />}</span>
                      <span className="max-w-[50%] flex-none truncate font-semibold"><InlineCode source={item.answer} /></span>
                    </li>
                  ))}
                </ul>
                <More rest={saidToday.length - saidShown} more={false} open={allSaid} onToggle={() => setAllSaid(value => !value)} />
              </Section>}
            </div>}
            {aimsSide && <Section name="目标">
              {missed(goalsRead) && <Missed />}
              {aims.length > 0 && <ul className={busySide ? "overflow-hidden rounded-lg border border-border bg-card" : "grid gap-2.5 min-[1100px]:grid-cols-2 [&>li]:rounded-lg [&>li]:border [&>li]:border-border [&>li]:bg-card"}>
                {aims.map(goal => {
                  const stage = stages?.find(item => item.goalId === goal.id && item.state === "active");
                  const counted = progressOf(milestones?.stages.filter(item => item.goalId === goal.id));
                  return (
                    <li key={goal.id} className={`flex flex-col gap-1 px-3.5 py-3 ${busySide ? "border-t border-border first:border-t-0" : ""}`}>
                      <p className="line-clamp-2 select-text font-semibold">{goalTitle(goal)}</p>
                      {stage && <p className="line-clamp-2 text-label text-text-secondary">{stage.deliverable}</p>}
                      {(counted && counted.total > 0 || progressUnread) && (
                        <div className="mt-1 flex items-center gap-2.5">
                          {counted && counted.total > 0 && <>
                            <span aria-hidden="true" className="h-[5px] min-w-0 flex-1 overflow-hidden rounded-full bg-line-strong"><span className="block h-full bg-(--role-green)" style={{ width: `${100 * counted.count / counted.total}%` }} /></span>
                            <span className="flex-none text-caption tabular-nums text-muted-foreground">{counted.word} {counted.count} / {counted.total}</span>
                          </>}
                          {progressUnread && <span role="status" aria-label="进度没读到" title="进度没读到" className="flex flex-none text-muted-foreground"><CircleHelp size={16} aria-hidden="true" /></span>}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>}
              {goals?.nextCursor && <p className="text-label text-text-secondary">还有更多</p>}
            </Section>}
          </div>
        </div>
      </div>
    </div>
  );
}
