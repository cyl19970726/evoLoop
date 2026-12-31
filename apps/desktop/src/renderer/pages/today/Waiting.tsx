/**
 * 等你: the first one or two large, answered where they are; the rest in a row of small ones, brought up with a press. While the person is
 * among them nothing moves: what is done or gone leaves a line in its place, and what arrives comes after everything.
 */
import { useRef, useState, type ReactNode, useLayoutEffect } from "react";
import { Minus } from "lucide-react";
import { useLink } from "../../data/hooks";
import { topicValue, watchTopic } from "../../data/store";
import type { AppView } from "../../../shared/bridge";
import type { TeamMember } from "../../../shared/team";
import { Question } from "../agent/Question";
import { InlineCode, plainCodeText } from "../agent/Markdown";
import { Kept, Line, Place, unseen, type Seen, type Slots } from "./slots";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { Stop } from "./useStops";
import { TaskItem, type TaskRow } from "./TaskRows";
import { since, waitingId, waitingSession, waitingSince, waitingTitle, type Waiting as Item } from "./order";

/** A row of small ones: one width each, and the row filled. */
const row = "grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-3.5";

export interface Answered { id: string; question: string; answer: string; at: number }
/** What was answered here while the window lives, by project: the line that stays behind for the rest of that day. */
const answered = new Map<string, Answered[]>();
export const answeredHere = (spaceId: string): Answered[] => answered.get(spaceId) ?? [];
/** It was not so after all. */
export function forget(spaceId: string, id: string): void { answered.set(spaceId, answeredHere(spaceId).filter(item => item.id !== id)); }

const app = { kind: "app" } as const;
let watching = false;
export function remember(spaceId: string, item: Answered): void {
  // A project signed out of leaves nothing behind.
  if (!watching) {
    watching = true;
    watchTopic<typeof app, AppView>(app, () => {
      const open = (topicValue(app) as AppView | undefined)?.spaces.map(space => space.id);
      if (open) for (const key of answered.keys()) if (!open.includes(key)) answered.delete(key);
    }, (_before, message) => message);
  }
  answered.set(spaceId, [...answeredHere(spaceId), item]);
}

/** A question that is gone says what the service lists as answered, and nothing where it lists nothing. */
export function seenAnswered(decisions: DecisionsForMe | null, id: string): Seen {
  const answer = decisions?.recentlyAnswered?.find(item => item.id === id)?.answer;
  return answer ? { line: `已经定了：${answer}`, below: null } : unseen;
}

const kinds = { stage_proposal: "阶段提议", role_proposal: "角色提议", task_question: "任务里的提问" } as const;
/** No space between two Chinese words, one before a number. */
const waited = (time: string): string => /^\d/.test(time) ? `等了 ${time}` : `等了${time}`;
const action = "flex h-8 w-fit items-center rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected";

/** Where everything stood when the person came among the cards; `after`: what has arrived since. */
interface Layout { stops: string[]; large: string[]; small: string[]; tasks: string[]; after: string[] }

/** A Task's place among the others: an id of its own kind, so that it is never taken for a question's. */
export const taskKey = (id: string): string => `task:${id}`;
const isTask = (id: string): boolean => id.startsWith("task:");

/** What every stop of one agent begins with. */
export const agentOf = (id: string): string => id.slice(0, id.lastIndexOf(":") + 1);
/**
 * A stop card gives its place to what is read of the same agent's stop now: the reason arrives late, or what stood there was the stop before,
 * shown from what was last read. A line keeps its place.
 */
function followStops(layout: Layout, now: string[], done: (id: string) => boolean): void {
  const follow = (id: string): string => now.includes(id) || done(id) ? id : now.find(other => other.startsWith(agentOf(id))) ?? id;
  layout.stops = layout.stops.map(follow);
  layout.after = layout.after.map(follow);
}

/**
 * Where the cards stand: as they are, or, with the person among them, as they stood when the person came, with what has arrived since after.
 * `stops`: the agents the person can set going, whose cards come first; `everyStop`: also those who cannot be any more.
 */
export function useCards(items: Item[], slots: Slots, stops: Stop[], everyStop: Stop[], stopSlots: Slots, held: boolean, tasks: string[] = []) {
  const [picked, setPicked] = useState<string | null>(null), [, setRound] = useState(0);
  const byId = new Map(items.map(item => [waitingId(item), item] as const));
  const ids = [...byId.keys()];
  const ordered = slots.order(picked && byId.has(picked) ? [picked, ...ids.filter(id => id !== picked)] : ids);
  const live: Layout = { large: ordered.slice(0, 2), small: ordered.slice(2).filter(id => byId.has(id)), stops: stopSlots.order(stops.map(stop => stop.id)), tasks, after: [] };
  // The titles and names of what has been here, to say which one is gone.
  const titles = useRef(new Map<string, string>());
  for (const item of items) titles.current.set(waitingId(item), waitingTitle(item));
  for (const stop of everyStop) titles.current.set(stop.id, stop.member.name);

  const frozen = useRef<Layout | null>(null);
  if (!held) frozen.current = null;
  else if (!frozen.current) { if (live.stops.length + live.large.length + live.small.length + live.tasks.length) frozen.current = { ...live, after: [] }; }
  else {
    const layout = frozen.current;
    followStops(layout, live.stops, id => !!stopSlots.pin(id)?.doneAt);
    const known = new Set([...layout.stops, ...layout.large, ...layout.small, ...layout.tasks, ...layout.after]);
    layout.after = [...layout.after, ...[...live.stops, ...live.large, ...live.small, ...live.tasks].filter(id => !known.has(id))];
  }
  const layout = frozen.current ?? live;
  const slotsOf = (id: string) => isStop(id) ? stopSlots : slots;
  const done = (id: string) => !!slotsOf(id).pin(id)?.doneAt;
  const there = (id: string) => isStop(id) ? everyStop.some(stop => stop.id === id) : byId.has(id);
  const next = layout.small.filter(id => byId.has(id)).length;
  // The card the keyboard brought up takes it; empty: the first of those just brought up.
  const aim = useRef<string | null>(null), brought = useRef(0);
  useLayoutEffect(() => {
    if (aim.current === null) return;
    const id = aim.current || layout.large[0];
    aim.current = null;
    if (id) slotsOf(id).focus(id);
  });
  return {
    layout, byId, titles: titles.current, slotsOf, done, next, everyStop, stops, items, held,
    /** Every large place is done with: the rest come up only when the person asks. */
    spent: held && next > 0 && layout.large.every(id => done(id) || !there(id)),
    /** What stands in a place of its own, done or not. */
    standing: [...layout.stops, ...layout.large, ...layout.after],
    relayout(keyboard: boolean) {
      if (keyboard) aim.current = "";
      for (const id of [...layout.stops, ...layout.large, ...layout.after]) if (done(id)) slotsOf(id).leave(id);
      frozen.current = null;
      setPicked(null);
      setRound(round => round + 1);
    },
    /** Brought up by a press: the one in the first large place takes its place in the row. */
    bring(id: string, keyboard: boolean) {
      if (keyboard) aim.current = id;
      // The second press of a double one lands on the card that has just gone down there.
      else if (Date.now() - brought.current < 500) return;
      brought.current = Date.now();
      setPicked(id);
      const kept = frozen.current, at = kept?.small.indexOf(id) ?? -1;
      if (kept && at >= 0) { const [first, ...rest] = kept.large; kept.large = [id, ...rest]; kept.small = kept.small.flatMap((other, n) => n !== at ? [other] : first ? [first] : []); }
    },
    put(id: string) { if (picked === id) setPicked(null); },
  };
}

const isStop = (id: string): boolean => id.startsWith("stop:");

/**
 * `single`: one below the other, for a column too narrow for two. `gone`: what to say where a card was and its press did not take it; `said`: what was
 * chosen elsewhere before a press here. `tasks`: the Tasks that wait, which 今天 lists beside the cards.
 */
export function Waiting({ cards, region, renderStop, gone, said, now, memberOf, onOpenAgent, single = false, tasks }: {
  cards: ReturnType<typeof useCards>; region: (element: HTMLElement | null) => (() => void) | undefined; renderStop: (stop: Stop) => ReactNode; gone: (id: string, name: string) => string; said: ReadonlyMap<string, string>;
  now: number; memberOf: (sessionId: string) => TeamMember | undefined; onOpenAgent: (memberId: string) => void; single?: boolean;
  /** `row` of a key in the layout; `waiting`: how many wait now; `counted`: whether the number of all that waits may be given, as beside 今天. */
  tasks?: { row: (key: string) => TaskRow | null; waiting: number; counted: boolean; onOpen: (key: string, keyboard: boolean) => void; onSeen: (key: string) => void };
}) {
  const online = useLink().state === "online";
  const { layout, byId, titles, slotsOf, done, everyStop, stops, items, held, next, spent } = cards;
  const card = (item: Item): ReactNode => {
    const member = memberOf(waitingSession(item) ?? "");
    const by = member?.name ?? (item.kind === "other" ? kinds[item.item.kind] : null);
    const head = (
      <p className="flex items-center gap-2 px-3 pt-3 text-label text-text-secondary">
        {by && <span>{by}</span>}<span className="text-muted-foreground">{waited(since(waitingSince(item), now))}</span>
      </p>
    );
    const foot = member ? <button type="button" className={`${action} flex-none`} onClick={() => onOpenAgent(member.id)}>去聊天</button> : null;
    if (item.kind === "other") return (
      <section key={waitingId(item)} aria-label={plainCodeText(item.item.title)} tabIndex={-1} className="appear flex flex-col overflow-hidden rounded-lg border border-warning bg-(--waiting-card)">
        {head}
        <h3 className="flex items-start gap-2.5 px-3 py-2.5 font-semibold"><span aria-hidden="true" className="mt-[7px] size-[7px] flex-none rounded-full bg-warning" /><span className="min-w-0 flex-1 select-text"><InlineCode source={item.item.title} /></span></h3>
        {item.item.detail && <p className="max-h-[200px] select-text overflow-y-auto whitespace-pre-wrap px-3 pb-2.5 pl-[29px] text-text-secondary"><InlineCode source={item.item.detail} /></p>}
        <p className="mt-auto border-t border-border px-3 py-2 text-label">要到工作台里处理</p>
      </section>
    );
    const id = waitingId(item);
    return <Question key={id} pending={item} online={online} className="flex flex-1 flex-col" head={head} foot={foot}
      onPress={(question, answer) => slotsOf(id).press(id, answer, { question, answer })}
      onAnswered={() => slotsOf(id).done(id)} onFailed={refused => slotsOf(id).failed(id, refused)} />;
  };
  // A pressed one that is done, or gone, is a line in its own place.
  const content = (id: string): ReactNode => {
    const pins = slotsOf(id), pin = pins.pin(id), elsewhere = said.get(id), name = titles.get(id) ?? "";
    // Which thing a line was about; a release's own words begin with the name.
    const about = (line: string): string | undefined => isStop(id) && line.startsWith(name) ? undefined : name;
    if (pin?.doneAt) {
      const line = elsewhere ? `已经定了：${elsewhere}` : pins.line(id);
      return <Kept about={about(line)} line={line} code={!isStop(id)} height={pin.height} doneAt={pin.doneAt} held={held} onLeave={() => { pins.leave(id); cards.put(id); }} />;
    }
    const stop = everyStop.find(item => item.id === id), item = byId.get(id);
    if (isStop(id) ? stop : item) return isStop(id) ? renderStop(stop!) : card(item!);
    const line = gone(id, name);
    return <Line about={about(line)} code={!isStop(id)}>{line}</Line>;
  };
  const place = (id: string): ReactNode => <Place key={id} held={held} register={slotsOf(id).slot(id)}>{content(id)}</Place>;
  const task = (key: string): ReactNode => {
    const row = tasks?.row(key);
    return row && <TaskItem key={key} id={key.slice("task:".length)} row={row} onOpen={keyboard => tasks!.onOpen(key, keyboard)} onSeen={() => tasks!.onSeen(key)} />;
  };
  // What came while the person was among the cards, in the order it came: Tasks next to each other share a row.
  const after = layout.after.reduce<string[][]>((runs, id) => { const last = runs.at(-1); if (isTask(id) && last && isTask(last[0]!)) last.push(id); else runs.push([id]); return runs; }, []);
  const shown = layout.stops.length + layout.large.length + layout.small.length + layout.tasks.length + layout.after.length > 0;
  const total = items.filter(item => !done(waitingId(item))).length + stops.filter(stop => !done(stop.id)).length + (tasks?.waiting ?? 0);
  return (
    <section ref={region} aria-label="等你" className={`flex flex-col gap-2 ${shown ? "" : "hidden"}`}>
      <h2 className="flex h-6 items-center gap-2 font-semibold">等你{(tasks?.counted ?? true) && total > 0 && <span className="text-label font-normal text-muted-foreground">{total} 件</span>}
        {spent && <button type="button" onClick={event => cards.relayout(event.detail === 0)} className="ml-2 h-6 rounded-md border border-line-strong px-2.5 text-label font-semibold hover:bg-selected">看下面 {next} 件</button>}
      </h2>
      {/* The rows of cards are as far apart as two cards in one. */}
      <div className="flex flex-col gap-3.5 empty:hidden">
        {layout.stops.length > 0 && <div className={`grid items-start gap-3.5 ${layout.stops.length > 1 ? "min-[1100px]:grid-cols-2" : ""}`}>{layout.stops.map(place)}</div>}
        {layout.large.length > 0 && <div className={`grid items-stretch gap-3.5 ${!single && layout.large.length > 1 ? "min-[1100px]:grid-cols-2" : ""}`}>{layout.large.map(place)}</div>}
        {layout.small.length + layout.tasks.length > 0 && <ul aria-label="还在等的" className={row}>
          {layout.small.map(id => {
            const item = byId.get(id);
            return (
              <li key={id} className="min-w-0">
                <button type="button" disabled={!item} onClick={event => cards.bring(id, event.detail === 0)} className="flex h-12 w-full items-center gap-2.5 rounded-lg border border-border px-3 text-left transition-colors duration-150 enabled:hover:bg-selected">
                  {item ? <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-warning" /> : <Minus size={16} aria-label="不用再等了" className="flex-none text-muted-foreground" />}
                  <span className="min-w-0 flex-1 truncate text-label font-semibold"><InlineCode source={titles.get(id) ?? ""} /></span>
                  {item && <span className="flex-none text-caption text-muted-foreground">{since(waitingSince(item), now)}</span>}
                </button>
              </li>
            );
          })}
          {layout.tasks.map(task)}
        </ul>}
        {after.length > 0 && <div className="flex flex-col gap-3.5">{after.map(run => isTask(run[0]!) ? <ul key={run[0]} aria-label="新到的任务" className={row}>{run.map(task)}</ul> : place(run[0]!))}</div>}
      </div>
    </section>
  );
}
