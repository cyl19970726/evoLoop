/**
 * 目标与任务 (canvas boards Goals, GoalZoom, GoalDone; the way of docs/frontend/pages/journey.md). Three to look at: each goal on a line of its stations (走到哪);
 * one canvas of all the Tasks, the whole and one goal of it at a size that can be read; the same Tasks as a list.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { everyMinute, readTime } from "../../shared/day";
import type { GoalMap, GoalMapTask, Pile } from "../../shared/goal-map";
import { useResource, useSpace, useZone } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import "./agent/agent.css";
import { anchorOf, anchorsOf, remember, restored, spotsOf } from "./goals/anchor";
import { useCalm } from "./goals/calm";
import { useHeldAt } from "./team/useFlow";
import { useStands } from "./goals/useStands";
import { Canvas, room, roomFor, type MiniBox } from "./goals/Canvas";
import "./goals/goals.css";
import { byGoal, isShown, leastWhole, overviewFor, zoomed, type Box, type Overview, type Zoomed } from "./goals/layout";
import type { Mover } from "./goals/mover";
import { pileColourOf } from "./goals/look";
import { One } from "./goals/One";
import { Pop, popRoom } from "./goals/Pop";
import { Search } from "./goals/Search";
import { stuck, type Stuck } from "./goals/stuck";
import { StuckList, stuckWide } from "./goals/StuckList";
import { namedStates } from "./goals/Road";
import { roadsOf, stateCounts, type StationState } from "./goals/stations";
import { RoadView } from "./goals/RoadView";
import { TaskList } from "./goals/TaskList";
import { fit, focusOn, toWorld, type Point, type Size, type View } from "./goals/view";
import { keep, recall, recalled, type Where } from "./goals/where";
import { Whole } from "./goals/Whole";
import { Age, AsOf, NothingYet } from "./ReadState";

/** Narrower than this, 卡住的 is opened over the canvas instead of standing beside it: what is left beside it has to hold the whole at `leastWhole`. */
const besideFrom = 1000;
/** On a canvas narrower than this the small map would lie over too much of the whole. */
const miniFrom = 900;
/** Made this large, and at least twice as large as it fits, the whole becomes the goal under the pointer; made this much smaller than it fits, a goal becomes the whole. */
const intoAt = 1.6, outAt = .72;
/** A goal is opened at a size its cards can be read in, even when not all of them are in the window then. */
const readable = .85;

/** All of it, however small that is. */
const fitted = (size: Size, bounds: Box): View => fit(bounds, size, room);
const homeWhole = (size: Size, bounds: Box): View => {
  const all = fitted(size, bounds);
  // Too small to read: at a size that can be, from the top; the rest is a scroll away.
  return all.scale >= leastWhole ? all : { scale: leastWhole, x: Math.max(room.left, (size.w - bounds.w * leastWhole) / 2) - bounds.x * leastWhole, y: room.top - bounds.y * leastWhole };
};
const homeOne = (goal: Box) => (size: Size, bounds: Box): View => {
  const all = focusOn(bounds, size, room, 1.3);
  return all.scale >= readable ? all : { scale: readable, x: 28 - bounds.x * readable, y: size.h / 2 - (goal.y + goal.h / 2) * readable };
};
const miniOf = (drawn: Overview | Zoomed): MiniBox[] => "rows" in drawn
  ? [...drawn.rows.flatMap(row => [{ box: row.card, place: null }, { box: row.tasksBox, place: null }]), ...drawn.places.map(item => ({ box: item.box, place: item.place }))]
  : [{ box: drawn.card, place: null }, ...drawn.groups.flatMap(group => [{ box: group.card, place: null }, ...group.tasks.map(item => ({ box: item.box, place: pileColourOf(item.task) }))])];

/** `change` is for the reader going somewhere else; `write` for how the drawing stands. Before a change it is asked how it stands: afterwards that would be said of another drawing. */
function useWhere(first: Where, mover: RefObject<Mover | null>): [where: Where, change: (part: Partial<Where>) => void, write: (part: Partial<Where>) => void] {
  const { id: spaceId } = useSpace(), [where, setWhere] = useState(first), now = useRef(where);
  const write = useCallback((part: Partial<Where>) => { now.current = { ...now.current, ...part }; keep(spaceId, now.current); setWhere(now.current); }, [spaceId]);
  const change = useCallback((part: Partial<Where>) => { mover.current?.settle(); write(part); }, [mover, write]);
  return [where, change, write];
}

/** By project, the Task whose page was opened from here by keyboard, until the keyboard is back where it was pressed. */
const leftBy = new Map<string, string>();
/**
 * Looked for once, at the first drawing that is `drawn` (the canvas draws a moment after the page). Not there any more: let go all the same, or the
 * keyboard would jump to it whenever it came up again. Not taken from where the reader has put it since.
 */
function useComeBack(drawn: boolean, find: (taskId: string) => HTMLElement | null) {
  const { id: spaceId } = useSpace();
  useEffect(() => {
    const taskId = drawn ? leftBy.get(spaceId) : undefined;
    if (!taskId) return;
    leftBy.delete(spaceId);
    if (document.activeElement === document.body) find(taskId)?.focus({ preventScroll: true });
  });
}

/** The first time, a few milliseconds go by until it is known where the reader was: nothing is drawn that would then jump. */
interface Ways { onOpenTask: (taskId: string) => void; onOpenAgent: (memberId: string) => void }
export function GoalsPage(ways: Ways) {
  const { id: spaceId } = useSpace(), [first, setFirst] = useState(() => recalled(spaceId));
  useEffect(() => { if (first) return; let left = false; void recall(spaceId).then(where => { if (!left) setFirst(where); }); return () => { left = true; }; }, [first, spaceId]);
  return first ? <Page first={first} {...ways} /> : null;
}
function Page({ first, onOpenTask, onOpenAgent }: { first: Where } & Ways) {
  const { id: spaceId } = useSpace(), zone = useZone(), read = useResource("goalMap"), [calm, region, until] = useCalm(read.data), map = useStands(calm), live = useStands(read.data), mover = useRef<Mover | null>(null), [where, change, write] = useWhere(first, mover);
  const [find, setFind] = useState<string | null>(null), { view, onlyOpen } = where;
  // A station was pressed with the keyboard: it goes there with the drawing that opens.
  const arriving = useRef(false);
  // The state pressed in the head of 走到哪: its stations are lit.
  const [lit, setLit] = useState<StationState | null>(null);
  // Before there is a goal there is no station to count.
  const counts = useMemo(() => view === "road" && map?.goals.length ? stateCounts(roadsOf(map)) : null, [view, map]);
  // Where 卡住的 is opened from in a narrow window: in the head, so it lies over nothing of the canvas.
  const [stuckAt, setStuckAt] = useState<HTMLElement | null>(null);
  const count = map && !map.truncated ? { all: map.tasks.length, open: map.tasks.filter(task => isShown(task, { onlyOpen: true })).length } : null;
  // 走到哪 has no 只看没落地的 to be seen in its head, so nothing is left out of what is looked for there.
  const narrowed = onlyOpen && view !== "road";
  const found = useMemo(() => { const looked = find?.trim().toLowerCase(); return map && looked ? map.tasks.filter(task => isShown(task, { onlyOpen: narrowed }) && task.title.toLowerCase().includes(looked)) : null; }, [map, find, narrowed]);
  const openPage = useCallback((taskId: string) => { if (keyed()) leftBy.set(spaceId, taskId); else leftBy.delete(spaceId); onOpenTask(taskId); }, [spaceId, onOpenTask]);
  // Opened with the keyboard: it goes into the card.
  const byKeys = useRef(false);
  const openHere = useCallback((task: GoalMapTask) => { byKeys.current = keyed(); change({ view: "canvas", goal: goalOf(map, task), task: task.id, one: null, station: null }); }, [map, change]);
  const toStation = useCallback((goalId: string, station: string | null) => { arriving.current = keyed(); change({ view: "canvas", goal: goalId, task: null, one: null, station }); }, [change]);
  const toGoal = useCallback((goalId: string) => toStation(goalId, null), [toStation]);
  const toggle = "selected-mark flex h-7 items-center rounded-[5px] px-2 min-[1100px]:px-3 text-label text-text-secondary transition-colors duration-150 hover:text-foreground";
  const chip = "selected-mark flex h-[30px] items-center gap-2 whitespace-nowrap rounded-md border border-line-strong px-2.5 text-label transition-colors duration-150 hover:bg-selected";
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="目标与任务" wraps actions={map && <>
        <span ref={setStuckAt} className="mr-1.5 flex empty:hidden" />
        {view === "road" ? counts && namedStates.map(([state, name, mark]) => <button key={state} type="button" aria-pressed={lit === state} onClick={() => setLit(before => before === state ? null : state)} className={`${chip} mr-1.5`}>
          <span aria-hidden="true" className={`size-[7px] flex-none rounded-full border ${mark}`} />{name}<span className="font-normal tabular-nums text-muted-foreground">{counts[state]}</span></button>) : <>
          <button type="button" aria-pressed={!onlyOpen} onClick={() => change({ onlyOpen: false })} className={chip}>全部{count && <span className="font-normal tabular-nums text-muted-foreground">{count.all}</span>}</button>
          <button type="button" aria-pressed={onlyOpen} onClick={() => change({ onlyOpen: true })} className={`${chip} ml-1.5`}>只看没落地的{count && <span className="font-normal tabular-nums text-muted-foreground">{count.open}</span>}</button>
        </>}
        <span className="ml-1.5"><Search value={find} onValue={setFind} found={view === "list" ? null : found ?? []} onTask={task => { setFind(null); openHere(task); }} /></span>
      </>}>
        {map && <div role="group" aria-label="看法" className="window-still flex flex-none items-center rounded-[7px] border border-line-strong p-[3px]">
          <button type="button" aria-pressed={view === "road"} onClick={() => change({ view: "road" })} className={toggle}>走到哪</button>
          <button type="button" aria-pressed={view === "canvas"} onClick={() => change({ view: "canvas" })} className={toggle}>画布</button>
          <button type="button" aria-pressed={view === "list"} onClick={() => change({ view: "list", only: null })} className={toggle}>列表</button>
        </div>}
        {until ? <AsOf words={zone ? `截至 ${readTime(until, zone)}` : "没读到最新的"} /> : <Age read={read} />}
      </PageHead>
      {!map ? <NothingYet read={read} thing="任务" again={[{ name: "goalMap" }]} /> : (
        <div ref={region} className="flex min-h-0 flex-1 flex-col">
          {view === "list" ? <Listed map={map} where={where} change={change} find={find ?? ""} byKeys={byKeys} onOpenTask={openPage} />
            : view === "road" ? <RoadView map={map} kept={where.road} onRest={road => write({ road })} mover={mover} lit={lit} onGoal={toGoal} onStation={toStation} onOpenAgent={onOpenAgent} />
            : <Drawn map={map} live={live ?? map} where={where} change={change} write={write} mover={mover} byKeys={byKeys} found={found} stuckAt={stuckAt} arriving={arriving} onOpenTask={openPage} onTask={openHere} />}
        </div>
      )}
    </div>
  );
}
/** A goal that is not in the map is none, as on the canvas. */
const goalOf = (map: GoalMap | null, task: GoalMapTask): string | null => map?.goals.some(goal => goal.id === task.goalId) ? task.goalId : null;

const keyed = (): boolean => !!document.activeElement?.matches(":focus-visible");

/** What the waits on this page are counted to; drawn again once a minute. */
function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  return useHeldAt(now);
}

function Listed({ map, where, change, find, byKeys, onOpenTask }: { map: GoalMap; where: Where; change: (part: Partial<Where>) => void; find: string; byKeys: RefObject<boolean>; onOpenTask: (taskId: string) => void }) {
  const now = useMinute(), at = useRef(where.listTop), later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useRef(() => undefined as void);
  useLayoutEffect(() => { save.current = () => { clearTimeout(later.current); change({ listTop: at.current }); }; });
  useEffect(() => () => save.current(), []);
  useComeBack(true, taskId => document.querySelector<HTMLElement>(`main button[data-task="${taskId}"]`));
  const onTop = useCallback((top: number) => { at.current = top; clearTimeout(later.current); later.current = setTimeout(() => save.current(), 250); }, []);
  return <TaskList key={where.only ?? "all"} map={map} now={now} onlyOpen={where.onlyOpen} only={where.only} onAll={() => { byKeys.current = keyed(); at.current = 0; change({ only: null, listTop: 0 }); }} byKeys={byKeys} find={find} top={where.listTop} onTop={onTop} onOpen={onOpenTask} />;
}

function Drawn({ map, live, where, change, write, mover, byKeys, found, stuckAt, arriving, onOpenTask, onTask }: {
  map: GoalMap; /** What was read last: the canvas may wait for the hand to rest, the card of one Task does not. */ live: GoalMap;
  where: Where; change: (part: Partial<Where>) => void; write: (part: Partial<Where>) => void; mover: RefObject<Mover | null>; byKeys: RefObject<boolean>; found: readonly GoalMapTask[] | null; stuckAt: HTMLElement | null; arriving: RefObject<boolean>; onOpenTask: (taskId: string) => void; onTask: (task: GoalMapTask) => void;
}) {
  const now = useMinute(), members = useResource("team").data?.members ?? [], { onlyOpen } = where;
  const [all, setAll] = useState<Size | null>(null), frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = frame.current!, look = () => setAll(before => before?.w === element.clientWidth && before.h === element.clientHeight ? before : { w: element.clientWidth, h: element.clientHeight });
    look();
    const watching = new ResizeObserver(() => flushSync(look)); watching.observe(element);
    return () => watching.disconnect();
  }, []);
  const [lit, setLit] = useState<string | null>(null), [open, setOpen] = useState(false), goalByKeys = useRef(arriving.current);
  useEffect(() => { arriving.current = false; }, [arriving]);
  const items = useMemo(() => stuck(map, now), [map, now]);

  // Gone, or never there: the whole.
  const rows = useMemo(() => byGoal(map), [map]), goal = where.goal !== undefined && rows.some(row => (row.goal?.id ?? null) === where.goal) ? where.goal : undefined;
  const wide = !!all && all.w >= besideFrom, size = useMemo(() => all && { w: all.w - (goal === undefined && wide ? stuckWide : 0), h: all.h }, [all, goal, wide]);
  const shape = size ? (size.w - room.left - room.right) / (size.h - room.top - room.bottom) : 1;
  const width = size ? size.w - room.left - room.right : undefined;
  // 看全图 was asked for: a window of another size shows all of it again, not just what can be read.
  const askedAll = useRef(false), homeAll = useCallback((seen: Size, bounds: Box) => askedAll.current ? fitted(seen, bounds) : homeWhole(seen, bounds), []);
  const whole = useMemo(() => overviewFor(map, { onlyOpen }, shape, width), [map, onlyOpen, shape, width]);
  const one = useMemo(() => goal === undefined ? null : zoomed(map, goal, { onlyOpen }, shape), [map, goal, onlyOpen, shape]), drawn = one ?? whole;
  const asked = where.station, there = asked ? one?.groups.find(group => group.stage?.id === asked)?.card : undefined;
  const anchors = useMemo(() => anchorsOf(drawn), [drawn]), spots = useMemo(() => spotsOf(drawn), [drawn]), mini = useMemo(() => miniOf(drawn), [drawn]);

  const toGoal = useCallback((id: string | null) => {
    goalByKeys.current = keyed() && !!document.activeElement?.closest(".goal-canvas, [aria-label=卡住的]"); setHover(null); change({ goal: id, one: null, task: null, station: null });
    // All of it was for that look: coming back shows the whole as at first. Moved by hand since, it is the reader's place and is kept.
    if (askedAll.current) { askedAll.current = false; if (mover.current?.untouched) write({ whole: null }); }
  }, [change, write, mover]);
  // Left by keyboard: it goes back onto that goal in the whole, not to nowhere with the drawing it was in.
  const leftGoal = useRef<string | null>(null);
  const toWhole = useCallback((fresh: boolean) => {
    if (goal !== undefined && keyed() && document.activeElement?.closest(".goal-canvas")) leftGoal.current = goal ?? "";
    setHover(null); change({ goal: undefined, task: null, one: null, station: null, ...fresh ? { whole: null } : {} });
  }, [change, goal]);
  const press = useCallback((task: GoalMapTask) => { setHover(null); if (goal === undefined || goalOf(map, task) !== goal) onTask(task); else { byKeys.current = keyed(); change({ task: task.id }); } }, [goal, map, change, onTask, byKeys]);
  const toList = useCallback((only: Pile) => { setHover(null); byKeys.current = keyed(); change({ view: "list", only, listTop: 0, task: null }); }, [change, byKeys]);
  // What is lit has to be seen: all of the drawing, beside the list where that lies over a narrow canvas.
  const light = (item: Stuck | null) => {
    setLit(item?.id ?? null);
    if (item && size && (!wide || !mover.current?.whole)) mover.current?.glide(fitted(wide ? size : { w: size.w - stuckWide, h: size.h }, drawn.bounds));
  };
  const litNow = items.find(item => item.id === lit && !item.taskId), on = useMemo(() => found ? new Set(found.map(task => task.id)) : litNow && goal === undefined ? new Set(litNow.taskIds) : null, [found, litNow, goal]);

  const task = one && where.task ? live.tasks.find(item => item.id === where.task) ?? null : null;
  const box = task && one!.groups.flatMap(group => group.tasks).find(item => item.task.id === task.id)?.box;
  // With the keyboard in it when it closes: back to where it was opened.
  const close = useCallback(() => {
    if (task && document.activeElement?.closest("[data-pop]")) frame.current!.querySelector<HTMLElement>(`.goal-canvas [data-task="${task.id}"]`)?.focus({ preventScroll: true });
    change({ task: null });
  }, [change, task]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || (event.target as HTMLElement).closest("input, [role=menu], [role=dialog], [role=alertdialog]")) return;
      if (task) close(); else if (goal !== undefined) toWhole(false); else if (open && !wide) setOpen(false); else if (lit) setLit(null); else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [task, goal, lit, open, wide, close, toWhole]);

  useEffect(() => {
    if (goal !== undefined || leftGoal.current === null || !size) return;
    frame.current!.querySelector<HTMLElement>(`.goal-canvas [data-goal="${leftGoal.current}"]`)?.focus({ preventScroll: true });
    leftGoal.current = null;
  });
  // The page of a Task opened from the card, or from the drawing.
  useComeBack(!!size, taskId => document.querySelector<HTMLElement>("[data-pop] [data-open]") ?? document.querySelector<HTMLElement>(`.goal-canvas [data-task="${taskId}"]`));
  // Only the drawing it opened takes the keyboard with it, not the next one.
  useEffect(() => { if (size) goalByKeys.current = false; byKeys.current = false; });

  const [hover, setHover] = useState<{ task: GoalMapTask; x: number; y: number } | null>(null);
  const onHover = useCallback((over: GoalMapTask | null, element: Element | null) => {
    if (!over || !element) { setHover(null); return; }
    const at = element.getBoundingClientRect(), around = frame.current!.getBoundingClientRect();
    setHover({ task: over, x: Math.min(Math.max(at.left + at.width / 2 - around.left, 160), around.width - 160), y: at.top - around.top });
  }, []);
  const onZoom = (view: View, point: Point, larger: boolean): boolean => {
    setHover(null);
    if (one) { if (larger || view.scale >= outAt * Math.min(readable, homeOne(one.card)(size!, one.bounds).scale)) return false; toWhole(true); return true; }
    if (!larger || view.scale < Math.max(intoAt, 2 * homeAll(size!, whole.bounds).scale)) return false;
    const { x, y } = toWorld(view, point), under = whole.rows.find(row => y >= row.card.y && y <= row.card.y + row.card.h && x >= row.card.x && x <= row.tasksBox.x + row.tasksBox.w);
    if (!under) return false;
    // Coming back shows the whole, not the few squares that filled the window last.
    change({ whole: null }); toGoal(under.goal?.id ?? null);
    return true;
  };
  const chosen = box ? anchorOf(task!.id) : null, kept = one ? where.one : where.whole;
  const rest = (view: View, seen: Size, home: boolean) => {
    // All of it, as asked for, is a way of standing to be kept like any other.
    const place = remember(view, seen, anchors, chosen), at = home && !(askedAll.current && !one) && place.on[0]?.key !== chosen ? null : place;
    write(one ? { one: at } : { whole: at });
  };
  // Handed on without a new function each time: the drawing is only made again when what is on it changed.
  const handle = useCallback((made: Mover | null) => { mover.current = made; }, [mover]), here = useCallback(() => mover.current?.home(), [mover]);
  return (
    <div ref={frame} className="relative min-h-0 flex-1 overflow-hidden">
      {size && (
        <Canvas key={`${one ? `goal:${goal}` : "whole"}${onlyOpen ? ":open" : ""}`} size={size} bounds={drawn.bounds} home={one ? homeOne(there ?? one.card) : homeAll} start={kept && restored(kept, size, anchors, chosen, roomFor(popRoom))} onRest={rest} onZoom={onZoom}
          anchors={anchors} spots={spots} mini={mini} lit={!!on} handle={handle}
          onWhole={() => { if (one) toWhole(true); else { askedAll.current = true; mover.current?.home(); } }} small={!one && size.w < miniFrom}
          show={task && box ? { anchor: chosen!, box, right: popRoom } : null}>
          {one ? <One map={map} asked={asked} drawn={one} truncated={map.truncated} now={now} chosen={task?.id ?? null} on={on} onGoal={toGoal} onTask={press} onHere={here} focus={goalByKeys.current} />
            : <Whole map={map} drawn={whole} all={whole.shown} truncated={map.truncated} now={now} on={on} onGoal={toGoal} onTask={press} onList={toList} onHover={onHover} />}
        </Canvas>
      )}
      {hover && <span className="pointer-events-none absolute z-10 max-w-[300px] -translate-x-1/2 -translate-y-full truncate rounded-md border border-line-strong bg-card px-2.5 py-1.5 text-label shadow-md" style={{ left: hover.x, top: hover.y - 6 }}>{hover.task.title}</span>}
      {task && <Pop key={task.id} focus={byKeys.current} task={task} map={live} now={now} members={members} onOpen={() => onOpenTask(task.id)} onTask={onTask} onClose={close} />}
      {goal === undefined && all && (wide || open) && <StuckList items={items} lit={lit} onLight={light} onTask={id => { const found = map.tasks.find(item => item.id === id); if (found) onTask(found); }} onGoal={toGoal} />}
      {goal === undefined && all && !wide && stuckAt && createPortal(<button type="button" aria-expanded={open} aria-pressed={open} onClick={() => setOpen(value => !value)} className="selected-mark flex h-[30px] items-center gap-2 whitespace-nowrap rounded-md border border-line-strong px-2.5 text-label hover:bg-selected">卡住的<span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${items.some(item => item.place === "waiting_you") || map.tasks.some(task => task.place === "handed_over" && task.forYou) ? "bg-warning" : "bg-muted-foreground"}`} /><span className="font-normal tabular-nums">{items.length}</span></button>, stuckAt)}
    </div>
  );
}
