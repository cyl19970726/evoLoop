/** The window of 走到哪 (canvas board GoalDone): the roads on the canvas, what opens at its right, and what stands there before there is a goal. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { X } from "lucide-react";
import { figure, goalTitle, monthDay, watched, type GoalMap, type GoalMapGoal } from "../../../shared/goal-map";
import { writePointed } from "../../../shared/pointed";
import type { TeamMember } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { Tell } from "../team/Tell";
import { remember, restored, type Anchor } from "./anchor";
import { Canvas, room, roomFor } from "./Canvas";
import { leastWhole, type Box } from "./layout";
import type { Mover } from "./mover";
import { popRoom } from "./Pop";
import { namedStates, Road, Source } from "./Road";
import { roadLayout, type StationState } from "./stations";
import { fit, type Size, type View } from "./view";
import type { Place } from "./where";

/** All of it where that can still be read; else from its upper left, and the rest is a scroll away. */
const home = (size: Size, bounds: Box): View => {
  const all = fit(bounds, size, room);
  return all.scale >= leastWhole ? all : { scale: leastWhole, x: Math.max(room.left, (size.w - bounds.w * leastWhole) / 2) - bounds.x * leastWhole, y: room.top - bounds.y * leastWhole };
};
const legend = namedStates.map(([state, name, mark]) => [state, mark, name] as const);
const firstLine = (text: string | null | undefined): string | null => text?.split("\n").map(line => line.trim()).find(Boolean) ?? null;

interface Props {
  map: GoalMap; /** Where it stood last; null: as at first. */ kept: Place | null; onRest: (stands: Place | null) => void; mover: RefObject<Mover | null>;
  lit: StationState | null;
  onGoal: (goalId: string) => void; onStation: (goalId: string, stageId: string) => void; onOpenAgent: (memberId: string) => void;
}

export function RoadView(props: Props) {
  const members = useResource("team").data?.members, maySay = useResource("me").data?.mayMessage !== false;
  const lead = maySay ? members?.find(member => member.lead && member.chat) : undefined;
  return props.map.goals.length ? <Roads {...props} lead={lead} /> : <NoGoal lead={lead} onOpenAgent={props.onOpenAgent} />;
}

/** Nothing is filled in: what is wanted is said to the lead, and the lead's page is where it is answered. */
function NoGoal({ lead, onOpenAgent }: { lead: TeamMember | undefined; onOpenAgent: (memberId: string) => void }) {
  return (
    <div className="goal-ground flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 overflow-y-auto px-7">
      <b className="text-[18px] font-semibold">还没有目标</b>
      {lead && <>
        <p className="text-[14.5px] text-text-secondary">跟{lead.name}说你想要什么结果</p>
        <div className="w-full max-w-[440px]">
          <Tell about={{ key: "goal:new", name: "目标", label: "想要什么结果", asks: "比如：客人问一句，10 分钟内有人回" }} lead={lead} onOpenAgent={onOpenAgent}
            compose={words => words} onSent={() => onOpenAgent(lead.id)} />
        </div>
      </>}
    </div>
  );
}

function Roads({ map, kept, onRest, mover, lit, onGoal, onStation, onOpenAgent, lead }: Props & { lead: TeamMember | undefined }) {
  const stages = useResource("stages").data, milestones = useResource("milestones").data?.stages;
  /** The check registered for the station; else the first line of what it is to deliver. Before the checks are read, neither: it would be taken back. */
  const sees = useCallback((stageId: string) => !milestones ? null : milestones.find(item => item.id === stageId)?.checkMethod?.trim() || firstLine(stages?.find(item => item.id === stageId)?.deliverable), [stages, milestones]);

  const [size, setSize] = useState<Size | null>(null), frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = frame.current!, look = () => setSize(before => before?.w === element.clientWidth && before.h === element.clientHeight ? before : { w: element.clientWidth, h: element.clientHeight });
    look();
    const watching = new ResizeObserver(() => flushSync(look)); watching.observe(element);
    return () => watching.disconnect();
  }, []);
  const width = size ? size.w - room.left - room.right : Infinity;
  const drawn = useMemo(() => roadLayout(map, width), [map, width]);
  const anchors = useMemo((): Anchor[] => drawn.rows.flatMap(row => [{ key: `road:goal:${row.road.goal.id}`, box: row.card }, ...row.stations.map(({ station, card }) => ({ key: `road:stage:${station.stage.id}`, box: card }))]), [drawn]);
  // In a window where the card moves to the other end of the line, what was held on to is not where it was: it starts over from the left.
  const first = useRef<boolean | null>(null);
  if (size && first.current === null) first.current = drawn.stacked;

  const [open, setOpen] = useState<{ of: "numbers" | "wrong"; goalId: string } | null>(null);
  const goal = open && map.goals.find(item => item.id === open.goalId), seen = goal ? watched(map, goal) : null;
  const shown = goal && seen?.set ? goal : null, box = shown && drawn.rows.find(row => row.road.goal.id === shown.id)?.card;
  // With the keyboard in the card when it closes: back to what opened it.
  const opener = useRef<HTMLElement | null>(null);
  const close = useCallback(() => {
    if (document.activeElement?.closest("[data-pop]")) opener.current?.focus({ preventScroll: true });
    setOpen(null);
  }, []);
  useEffect(() => {
    if (!shown) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.target instanceof Element && event.target.closest("input, textarea")) return;
      event.preventDefault(); close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [shown, close]);
  const show = useCallback((of: "numbers" | "wrong", goalId: string) => { opener.current = document.activeElement as HTMLElement | null; setOpen({ of, goalId }); }, []);
  const onNumbers = useCallback((goalId: string) => show("numbers", goalId), [show]);
  const onWrong = useCallback((goalId: string) => show("wrong", goalId), [show]);
  const handle = useCallback((made: Mover | null) => { mover.current = made; }, [mover]);

  return (
    <div ref={frame} className="relative min-h-0 flex-1 overflow-hidden">
      {size && (
        <Canvas key={drawn.stacked ? "before" : "after"} size={size} bounds={drawn.bounds} home={home} start={kept && first.current === drawn.stacked ? restored(kept, size, anchors, null, roomFor(popRoom)) : null}
          onRest={(view, seenBy, atHome) => onRest(atHome ? null : remember(view, seenBy, anchors, null))} onZoom={() => false} anchors={anchors} spots={anchors} mini={[]} small lit={!!lit} legend={legend} handle={handle}
          onWhole={() => mover.current?.home()} show={shown && box ? { anchor: `road:goal:${shown.id}`, box, right: popRoom } : null}>
          <Road map={map} drawn={drawn} sees={sees} lit={lit} onGoal={onGoal} onStation={onStation} onNumbers={onNumbers} onWrong={lead ? onWrong : undefined} />
        </Canvas>
      )}
      {shown && open!.of === "numbers" && <Readings key={shown.id} map={map} goal={shown} onClose={close} />}
      {shown && open!.of === "wrong" && lead && <Wrong key={shown.id} map={map} goal={shown} lead={lead} onClose={close} onOpenAgent={onOpenAgent} />}
    </div>
  );
}

/** A card at the right of the canvas, as the one of a Task. */
function Side({ label, title, onClose, children }: { label: string; title: string; onClose: () => void; children: ReactNode }) {
  return (
    <section data-pop="" aria-label={label} className="appear absolute right-4 top-4 flex max-h-[calc(100%-88px)] w-[318px] flex-col gap-3 overflow-y-auto rounded-lg border border-line-strong bg-card py-4 shadow-lg">
      <div className="flex items-start gap-2 px-4">
        <h2 className="min-w-0 flex-1 select-text text-[16px] font-semibold leading-[1.45]">{title}</h2>
        <button type="button" autoFocus aria-label="关闭" onClick={onClose} className="-mr-1.5 -mt-1 flex size-8 flex-none items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground"><X size={16} aria-hidden="true" /></button>
      </div>
      {children}
    </section>
  );
}

function Readings({ map, goal, onClose }: { map: GoalMap; goal: GoalMapGoal; onClose: () => void }) {
  const held = goal.measure!;
  return (
    <Side label={`读到的数：${goalTitle(goal)}`} title={goalTitle(goal)} onClose={onClose}>
      <p className="px-4 text-text-secondary">{held.what}</p>
      <ul className="flex flex-col gap-2.5 px-4">
        {[...held.readings].reverse().map(item => (
          <li key={item.id} className="min-w-0">
            <span className="flex justify-between gap-3"><span>{monthDay(item.readOn, map.today)}</span><span className="font-semibold tabular-nums">{figure(item.value)}{held.unit ? ` ${held.unit}` : ""}</span></span>
            <span className="block text-label text-text-secondary"><Source words={item.source} /></span>
          </li>
        ))}
      </ul>
      {held.more && <p className="px-4 text-label text-text-secondary">更早的没列</p>}
    </Side>
  );
}

/** What is written goes with what is said, so that the lead knows what is meant. Nothing is sent by opening this. */
function Wrong({ map, goal, lead, onClose, onOpenAgent }: { map: GoalMap; goal: GoalMapGoal; lead: TeamMember; onClose: () => void; onOpenAgent: (memberId: string) => void }) {
  const name = goalTitle(goal), seen = watched(map, goal);
  if (!seen?.set) return null;
  const now = seen.now ? `${seen.now.amount}${seen.now.unit ? ` ${seen.now.unit}` : ""}，${seen.now.on}读的，${seen.now.source}` : "还没读过";
  const quote = `要到：${seen.target}\n现在：${now}`;
  return (
    <Side label={`跟${lead.name}说这个目标`} title={`跟${lead.name}说这个目标`} onClose={onClose}>
      <blockquote aria-label="带上的这段" className="mx-4 select-text whitespace-pre-wrap border-l-2 border-brand pl-3 text-text-secondary [overflow-wrap:anywhere]">{`${name}\n${quote}`}</blockquote>
      <div className="-mb-4">
        <Tell about={{ key: `goal:${goal.id}`, name, label: "哪里不对", asks: "哪里不对" }} lead={lead} onOpenAgent={onOpenAgent}
          compose={words => writePointed({ kind: "goal", label: name, where: [`目标 ${goal.id}`], quote }, words)} />
      </div>
    </Side>
  );
}
