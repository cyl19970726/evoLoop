/**
 * 团队 · 协作 (canvas board 55): at which of the five steps the open work stands, and what of it was handed on and waits to be taken up, the longest
 * first. One of them is opened beside the list (`One`). As the rest of 团队 it is there to be looked at. What nobody wrote down is not drawn: how many of today's came is counted from the day's
 * events, what was sent back from what who tried it said.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { dayOf, everyMinute, midnightOf, turned } from "../../../shared/day";
import type { GoalMapTask } from "../../../shared/goal-map";
import { atNow, flowOf, isSeatOf, LEAD, longWait, toTakeUp, type Flow, type Item, type StepName } from "../../../shared/steps";
import { seenTo, withPast } from "../../../shared/team-day";
import { stillWaiting, type TeamMember } from "../../../shared/team";
import { carded } from "../../../shared/waiting";
import { useLink, useResource, useResources, useSpace, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { counted } from "../goals/look";
import { Age, NothingYet } from "../ReadState";
import { knownName, named } from "../task/side";
import { useStops, type Stop } from "../today/useStops";
import { notThere, useTrust } from "../trust";
import { Named, type Who } from "./Face";
import { waitedFor, waitedMs, waitWords } from "./handed";
import { One } from "./One";
import { Tabs, type Side } from "./Tabs";
import { useColumn } from "./useColumn";
import { useOfToday } from "./useOfToday";

const minute = 60_000;
/** How long the bar is: from here on it is full, and only the words say how long. */
const barMs = 180 * minute;
/** As many of a list at first. */
const shownAtFirst = 20;

function Step({ name, count, line, worst, used, at, dim, onPress }: { name: string; count: string | null; line: string; worst?: boolean; used?: boolean; at: boolean; dim: boolean; onPress: (() => void) | null }) {
  const ink = worst ? "text-destructive" : "", look = `flex min-w-0 flex-col justify-center rounded-md border px-2.5 py-2 text-left leading-normal @[860px]:px-3.5 ${used ? "border-(--role-green)" : worst ? "border-destructive" : at ? "border-foreground" : "border-line-strong"} ${
    at ? worst ? "bg-destructive/15" : "bg-selected" : "bg-background"} ${dim ? "opacity-55" : ""}`;
  const words = <>
    <span className="flex flex-wrap items-baseline justify-between gap-x-2"><b className="font-semibold">{name}</b>{count && <b className={`whitespace-nowrap font-semibold tabular-nums ${used ? "text-(--role-green)" : ink}`}>{count}</b>}</span>
    <span className={`min-h-[1.5em] text-label ${worst ? ink : "text-text-secondary"}`}>{line}</span>
  </>;
  return onPress ? <button type="button" aria-pressed={at} onClick={onPress} className={`${look} transition-colors duration-150 hover:bg-selected`}>{words}</button> : <div className={look}>{words}</div>;
}
const Arrow = () => (
  <svg viewBox="0 0 24 8" aria-hidden="true" className="h-2 w-full min-w-0 self-center overflow-visible text-muted-foreground" preserveAspectRatio="xMaxYMid meet"><path d="M0 4H22M18.5 1 22 4l-3.5 3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

/** The five steps in a row, and what came back from being tried. */
function Steps({ flow, came, used, more, now, at, red, onStep }: { flow: Flow; /** Null: not read. */ came: string | null; used: string | null; more: boolean; now: number; at: StepName | null; /** Whether it can be told yet what waits too long. */ red: boolean; onStep: (step: StepName | null) => void }) {
  const press = (name: StepName) => () => onStep(at === name ? null : name);
  return (
    <section aria-label="活停在哪一步" className="@container rounded-lg border border-line-strong bg-card px-4 py-5">
      <div className="grid grid-cols-[repeat(4,minmax(0,1fr)_12px)_minmax(0,1fr)] gap-x-1 @[860px]:grid-cols-[84px_repeat(5,30px_minmax(0,1fr))]">
        <p className="col-span-full mb-3 flex items-baseline gap-2.5 @[860px]:col-span-1 @[860px]:mb-0 @[860px]:flex-col @[860px]:justify-center @[860px]:gap-0">{came !== null && <><span className="text-text-secondary">今天进来</span><b className="text-[17px] font-semibold tabular-nums">{came}</b></>}</p>
        {flow.steps.map(({ name, count, since, unasked, worst }, index) => (
          <Cell key={name} first={index === 0}>
            <Step name={name} count={counted(count, more)} worst={red && worst} at={at === name} dim={at !== null && at !== name} onPress={count ? press(name) : null}
              line={[since && `最久 ${waitedFor(Math.max(0, now - Date.parse(since)))}`, unasked && `${unasked} 件还没派人`].filter(Boolean).join("，")} />
          </Cell>
        ))}
        <Cell first={false}>
          <Step name="真用过" used count={used} at={at === "真用过"} dim={at !== null && at !== "真用过"} onPress={flow.toUse ? press("真用过") : null} line={[used === null ? "没读到" : "今天", flow.toUse ? `还有 ${flow.toUse} 件等人用` : ""].filter(Boolean).join("，")} />
        </Cell>
        {/* From the middle of 试 back to the middle of 做. */}
        {flow.back > 0 && <div className="col-[3/6] mx-[calc((100%_-_20px)/4)] flex h-8 items-end justify-center @[860px]:col-[5/8] @[860px]:mx-[calc((100%_-_38px)/4)]">
          <p className="relative flex h-6 w-full items-end justify-center border-x border-b border-destructive text-label text-destructive">
            <svg viewBox="0 0 8 6" aria-hidden="true" className="absolute -left-[4.5px] -top-px h-1.5 w-2"><path d="M1 5 4 1l3 4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
            <span className="translate-y-1/2 whitespace-nowrap bg-card px-2.5">退回 {counted(flow.back, more)}</span>
          </p>
        </div>}
      </div>
    </section>
  );
}
/** With the way to it from the one before. The way from what came in is only there where that stands in the same row. */
const Cell = ({ first, children }: { first: boolean; children: ReactNode }) => <><span className={first ? "hidden @[860px]:flex" : "flex"}><Arrow /></span>{children}</>;

/** How long, against the half hour in which it is to be taken up. */
function Bar({ item, ms, long }: { item: Item; ms: number; long: boolean }) {
  const part = (of: number) => `${Math.min(1, of / barMs) * 100}%`, late = long && !item.stop, ink = !long ? "bg-running" : item.yours ? "bg-warning" : "bg-destructive";
  return (
    <span aria-hidden="true" className="relative h-[22px]">
      <span className="absolute inset-x-0 top-[7px] h-2 overflow-hidden rounded-[3px] bg-border">
        <span className={`absolute inset-y-0 left-0 ${late ? "bg-text-secondary/40" : ink}`} style={{ width: part(late ? longWait : ms) }} />
        {late && <span className={`absolute inset-y-0 ${ink}`} style={{ left: part(longWait), right: `calc(100% - ${part(ms)})` }} />}
      </span>
      {toTakeUp(item) && <span title={item.waits === "hand" ? "该在 30 分钟内交" : "该在 30 分钟内接"} className="absolute top-0.5 h-[18px] w-0.5 bg-text-secondary" style={{ left: part(longWait) }} />}
    </span>
  );
}

function Line({ item, title, from, to, words, long, worst, now, seen, opened, onOpen, onStop, onToday }: { item: Item; title: string; from: Who | null; to: Who | null; words: string; long: boolean; worst: boolean; now: number; /** What was written of it since it waits; that it was not read, where it was not. */ seen: string | null;
  /** It stands beside the list. */ opened: boolean; onOpen: (() => void) | null; onStop: () => void; onToday: () => void }) {
  const ms = waitedMs(item, long, now), ink = !long ? "" : item.yours ? "text-warning" : "text-destructive";
  return (
    <li className={`relative grid min-h-[50px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-border px-4 py-1.5 first:border-t-0 has-[button:hover]:bg-selected ${opened ? "bg-selected" : ""} @[700px]:grid-cols-[226px_minmax(0,1fr)_44px_132px_96px] @[1000px]:grid-cols-[238px_minmax(0,1fr)_44px_132px_180px_96px_176px]`}>
      <span className="order-1 min-w-0 @[700px]:order-2">{onOpen
        ? <button type="button" data-opens={item.taskId} aria-expanded={opened} onClick={onOpen} title={title} className="block max-w-full truncate text-left after:absolute after:inset-0">{title}</button>
        : <span className="block truncate" title={title}>{title}</span>}</span>
      <span className="order-3 col-span-2 flex min-w-0 items-center gap-3 @[700px]:contents">
        <span className="flex min-w-0 items-center gap-2 @[700px]:order-1 @[700px]:grid @[700px]:grid-cols-[minmax(0,1fr)_14px_minmax(0,1fr)]">
          {from ? <Named who={from} /> : <span className="hidden @[700px]:block" />}{from && to ? <ChevronRight size={14} aria-label="交给" className="flex-none text-muted-foreground" /> : <span className="hidden @[700px]:block" />}{to && <Named who={to} />}
        </span>
        <span className={`flex-none @[700px]:order-3 ${worst ? "text-destructive" : "text-text-secondary"}`}>{item.step}</span>
        <span className="min-w-0 truncate text-text-secondary @[700px]:order-4" title={words}>{words}</span>
      </span>
      <span className="hidden @[1000px]:order-5 @[1000px]:block">{ms !== null && <Bar item={item} ms={ms} long={long} />}</span>
      <span className={`order-2 whitespace-nowrap text-right tabular-nums @[700px]:order-6 @[700px]:text-left ${ink}`}>{ms !== null && waitedFor(ms)}</span>
      <span className={`order-7 col-span-2 min-w-0 @[700px]:col-span-full @[1000px]:col-span-1 ${item.stop || item.yours || seen ? "" : "hidden @[1000px]:block"}`}>
        {item.stop ? <button type="button" onClick={onStop} className="relative flex h-[30px] items-center rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-background">看它怎么处理</button>
          : item.yours ? <button type="button" onClick={onToday} className="relative flex items-center gap-1 rounded-sm text-warning hover:underline">在“今天”等你<ChevronRight size={14} aria-hidden="true" /></button>
          : seen && <span className="block truncate text-text-secondary" title={seen}>{seen}</span>}
      </span>
    </li>
  );
}

function List({ title, items, partial, action, whole, onWhole, children }: { title: string; items: readonly Item[]; /** Who took them up was not all read. */ partial: boolean; action?: ReactNode; /** All of them were asked for. */ whole: ReadonlySet<string>; onWhole: (title: string) => void; children: (item: Item) => ReactNode }) {
  const shown = whole.has(title) ? items : items.slice(0, shownAtFirst);
  if (!items.length) return null;
  return (
    <section aria-label={title}>
      <div className="flex h-8 items-center gap-2.5"><h2 className="text-[15px] font-semibold">{title}</h2><span className="text-label tabular-nums text-text-secondary">{items.length} 件</span>{partial && <span role="status" className="text-label text-text-secondary">没读全</span>}{action && <span className="ml-auto">{action}</span>}</div>
      <div className="@container overflow-hidden rounded-lg border border-line-strong bg-card">
        <ul>{shown.map(children)}</ul>
        {shown.length < items.length && <button type="button" onClick={() => onWhole(title)} className="h-11 w-full border-t border-border px-4 text-left text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground">看全部 {items.length} 件</button>}
      </div>
    </section>
  );
}

export function WorkPage({ task, onSide, onTask, onOpenAgent, onOpenTask, onToday }: { /** Which Task's column is open. */ task: string | null; onSide: (side: Side) => void; onTask: (taskId: string | null) => void; onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string) => void; onToday: () => void }) {
  const { actorId } = useSpace(), zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped";
  const [clock, setClock] = useState(Date.now), [step, setStep] = useState<StepName | null>(null);
  // Kept here: where one that is opened takes the place of the lists, they are drawn anew once it is shut.
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set()), lists = { whole, onWhole: (title: string) => setWhole(before => new Set(before).add(title)) };
  useEffect(() => everyMinute(setClock), []);
  const workRead = useResource("openWork"), teamRead = useResource("team"), mapRead = useResource("goalMap"), askedRead = useResource("decisions"), { stops } = useStops();
  const { read: dayRead, past } = useOfToday("teamDay", clock), { read: closingsRead, day: closings } = useOfToday("closings", clock), closingsOld = useTrust(closingsRead) === "old";
  const work = workRead.data, team = teamRead.data, map = mapRead.data, workNew = useTrust(workRead) === "fresh";
  // Read some time ago and not since, it is known up to then how things stand: no wait has grown longer than that.
  const readAt = workRead.readAt ? Date.parse(workRead.readAt) : 0, now = (offline || !workNew) && readAt ? readAt : Math.max(clock, readAt), today = zone ? dayOf(now, zone) : "";
  const turns = zone && !turned(dayRead.data, now, zone) && dayRead.data?.whole ? dayRead.data.turns : null;
  // Who took it up, and whether it is the person's, is in three more readings. Until they are there nothing is said to wait too long; one that could
  // not be read is said to be missing, for what it would have told may be taken up already.
  const rest = [{ read: mapRead, here: !!map, trust: useTrust(mapRead) }, { read: askedRead, here: !!askedRead.data, trust: useTrust(askedRead) }, { read: dayRead, here: !!turns, trust: useTrust(dayRead) }];
  const settled = rest.every(({ read, here, trust }) => here || trust === "old" || notThere(read) || trust === "fresh" && !(past && read === dayRead)), missing = settled && rest.some(({ here, trust }) => !here || trust === "old" && !offline);

  const places = new Map(map?.tasks.map(task => [task.id, task])), members = withPast(team?.members ?? [], dayRead.data?.owners), lead = members.find(member => member.lead);
  const heardOf = (task: GoalMapTask | undefined) => task && !task.waitingTaskId ? named(task)?.waitingOn : null;
  /** An agent goes by an identity of its own in what it is asked to try, which the team does not list: by its name it is known again. */
  const calledSo = (name: string | null | undefined): TeamMember | null => { const found = name ? members.filter(each => each.name === name) : []; return found.length === 1 ? found[0]! : null; };
  const seated = (work?.tasks ?? []).map(task => {
    const { by, waits } = task.at, seat = waits === "try" && by && by !== actorId && !members.some(each => isSeatOf(each, by)) ? calledSo(heardOf(places.get(task.id))) : null;
    return seat?.sessionId ? { ...task, at: { ...task.at, by: seat.sessionId } } : task;
  });
  const flow = flowOf(work?.tasks ?? [], stops.map(({ id, member, since, taskId }) => ({ id, memberId: member.id, since, ...taskId !== undefined && { taskId } })),
    { map: places, carded: carded(askedRead.data && stillWaiting(askedRead.data, new Date(now))), ...atNow(seated, turns ?? [], members, rest[2]!.trust === "fresh"), today, dayOf: at => zone ? dayOf(at, zone) : "" }, now);
  const listed = [...flow.long, ...flow.fine], all = [...listed, ...flow.rest], late = new Set(flow.long.map(item => item.key));
  const at = step && all.some(item => item.step === step) ? step : null, chosen = at && all.filter(item => item.step === at);
  // Of those that wait too long, as many as are listed at first: each is one more thing to ask for.
  const follows = useResources("taskFollowUp", flow.long.flatMap(item => item.taskId && !item.stop && !item.yours ? [item.taskId] : []).slice(0, shownAtFirst));
  const shutTask = useCallback(() => onTask(null), [onTask]), { body, beside, shut } = useColumn(task, shutTask);
  const tabs = <Tabs at="work" onGo={onSide} />;
  if (!work || !team) return <><PageHead title="团队">{tabs}</PageHead><NothingYet read={work ? teamRead : workRead} thing="团队" /></>;

  const you: Who = { id: actorId, name: "你", it: "你" }, titles = new Map(work.tasks.map(task => [task.id, task.title])), titleOf = (id: string) => titles.get(id) ?? places.get(id)?.title;
  const agent = (member: TeamMember): Who => ({ id: member.id, name: member.name, it: "它" });
  /** `heard`: how the map calls it, for one that is not in the team. With two seats of one role it is not told which of them it is. */
  const who = (id: string | null, heard?: string | null): Who | null => {
    if (id === LEAD) return lead ? agent(lead) : { id, name: "统筹", it: "它" };
    const called = calledSo(heard);
    if (!id) return heard ? called ? agent(called) : { id: heard, name: heard, it: "对方" } : null;
    if (id === actorId) return you;
    const seats = members.filter(each => each.sessionIds.includes(id)), of = seats.length ? seats : members.filter(each => each.roleId === id);
    if (of.length === 1) return agent(of[0]!);
    if (!of.length && called) return agent(called);
    const name = heard ?? (of.length ? null : knownName(id, actorId, members)) ?? null;
    return { id, name, it: "对方" };
  };
  const stopOf = (item: Item): Stop | undefined => stops.find(stop => stop.id === item.stop?.id);
  /** What there is to say of one, in its line and beside the list. */
  const told = (item: Item) => {
    const place = item.taskId ? places.get(item.taskId) : undefined, stop = stopOf(item), done = ["try", "release", "close", "use"].includes(item.waits), long = late.has(item.key);
    // Asked for by name, and the service has it that they cannot do it: it is not theirs.
    const to = stop ? agent(stop.member) : item.yours ? you : who(item.by === actorId && place?.place === "waiting_other" ? null : item.by, heardOf(place));
    // What the person is asked on the way is asked by who has the work.
    const from = stop ? null : who(item.yours && !done ? item.by : item.from, place?.checkedBy?.id === item.from ? place?.checkedBy?.name : null);
    const title = item.title ?? (item.taskId ? titleOf(item.taskId) : undefined) ?? (stop?.taskId === null ? "没在任务上" : stop && !stop.taskId ? "停在哪件还没读到" : stop?.why || "任务名没读到");
    return { item, title, from: from?.id === to?.id ? null : from, to, long, words: waitWords(item, to?.it ?? "对方", titleOf, long), stop };
  };
  const line = (item: Item) => {
    const { stop, words, ...rest } = told(item), followUp = item.taskId ? follows.get(item.taskId) : undefined, { taskId } = item;
    return <Line key={item.key} {...rest} worst={rest.long && flow.steps.some(each => each.worst && each.name === item.step)} now={now} opened={!!taskId && taskId === task}
      words={stop?.cause ? `停住了：${stop.cause}` : words} seen={!rest.long || item.stop || item.yours ? null : followUp?.data ? seenTo(followUp.data.followUp, item.since)?.what ?? null : "没读"}
      onOpen={taskId ? () => taskId === task ? shut() : onTask(taskId) : null} onStop={() => onOpenAgent((lead ?? stop?.member)!.id)} onToday={onToday} />;
  };
  const opened = () => {
    const item = all.find(each => each.taskId === task) ?? null, of = item && told(item), place = places.get(task!), dayOld = rest[2]!.trust === "old", readTo = dayRead.readAt ? Date.parse(dayRead.readAt) : now;
    // The map gives those that tried something their names. In the line of it who it waits for may be told by more than the identifier; of one that stands
    // still, or waits for the person, the line names somebody else.
    const names = new Map(map?.tasks.flatMap(({ checkedBy }) => checkedBy?.name ? [[checkedBy.id, checkedBy.name] as const] : []));
    const known = (id: string): Who | null => of && id !== actorId && !of.item.yours && !of.stop && (id === of.item.by ? of.to : id === of.item.from ? of.from : null) || who(id, names.get(id));
    return <One key={task} taskId={task!} item={item} title={of?.title ?? titleOf(task!) ?? null} from={of?.from ?? null} to={of?.to ?? null} words={of?.words ?? ""} long={!!of?.long} ms={item && waitedMs(item, of!.long, now)}
      stops={stops.filter(stop => stop.taskId === task).sort((a, b) => (a.since ?? "9999").localeCompare(b.since ?? "9999"))} awaited={!item || item.stop || item.yours ? null : members.find(member => member.id === of?.to?.id) ?? null}
      day={zone && dayRead.data && !turned(dayRead.data, now, zone) ? { ...dayRead.data, whole: dayRead.data.whole && (!dayOld || offline), start: midnightOf(now, zone).getTime() } : null} dayAt={dayOld ? Math.min(readTo, now) : now} dayMissed={!!item && !item.yours && !notThere(dayRead) && (!turns || dayOld && !offline)}
      members={members} who={known} ranBy={place?.workSessionId ?? null} now={now} onClose={shut} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask} onToday={onToday} />;
  };
  // Read before today, or not again since, it does not say that nothing was used today.
  const mapOf = mapRead.readAt && zone ? dayOf(mapRead.readAt, zone) : null, thisDay = zone ? dayOf(clock, zone) : null;
  const usedToday = map && zone && mapOf === thisDay && (offline || rest[0]!.trust !== "old") ? map.tasks.filter(task => task.place === "used" && task.since && dayOf(task.since, zone) === thisDay).length : null;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="团队">{tabs}<Age read={workRead} />{!settled && <span role="status" aria-label="还在读谁接了" title="还在读谁接了" className="flex flex-none text-muted-foreground"><LoaderCircle size={14} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /></span>}</PageHead>
      <div ref={body} className="flex min-h-0 flex-1">
        {task && !beside && settled ? opened() : (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-3.5 px-7 py-4">
              <div>
                <h2 className="flex h-8 items-center text-[15px] font-semibold">今天的活，停在哪一步</h2>
                <Steps flow={flow} came={closings && (offline || !closingsOld) ? counted(closings.came, closings.more) : null} used={usedToday === null ? null : counted(usedToday, map!.truncated)} more={work.more} now={now} at={at} red={settled} onStep={setStep} />
              </div>
              {settled && (chosen
                ? <List {...lists} title={at === "真用过" ? "交了，等人用的" : `停在“${at}”的`} items={chosen} partial={missing} action={<button type="button" onClick={() => setStep(null)} className="flex h-[30px] items-center rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-selected">看全部 {listed.length} 件</button>}>{line}</List>
                : <><List {...lists} title="等太久了" items={flow.long} partial={missing}>{line}</List><List {...lists} title="正常等着" items={flow.fine} partial={missing && !flow.long.length}>{line}</List></>)}
            </div>
          </div>
        )}
        {task && beside && settled && <aside className="flex min-h-0 w-[35%] min-w-[340px] max-w-[420px] flex-none border-l border-border">{opened()}</aside>}
      </div>
    </div>
  );
}
