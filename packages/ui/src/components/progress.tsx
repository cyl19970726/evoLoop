import * as React from "react";
import { cn } from "../lib/cn";
import { groundStyle, toneStyle, type Ground, type Tone } from "../lib/tone";
import { Icon } from "./icon";

/*
 * Progress and time (docs/frontend/visual-language-design.md): a step bar for how far a piece of work has come, a time axis
 * for dates against today, a timeline for what happened in order and who did it. Only the step in progress and the current
 * date glow; only the mark of the event in progress moves.
 */

export interface Step {
  /** The name of the step, for example 承接. */
  label: string;
  /** A second line under it, for example 已接受. Not shown in the compact bar. */
  note?: string | undefined;
}

export interface StepsProps {
  /** The steps in order: 承接, 进行, 交付, 验收 for a task. */
  steps: readonly Step[];
  /** The index of the step in progress. Steps before it are done; `steps.length` means all are done, -1 that none has begun. */
  current: number;
  /** Overrides the spoken summary (进度：进行，第 2 步，共 4 步). */
  label?: string | undefined;
  tone?: Tone | undefined;
  /** Smaller dots, no ticks and no second line, for a card in a side panel. */
  compact?: boolean | undefined;
  /** The surface the bar sits on, so the hollow dots take its colour. A card by default. */
  ground?: Ground | undefined;
  className?: string | undefined;
}

const stepWords = { done: "已完成", current: "进行中", todo: "未开始" } as const;

/** How far a piece of work has come, as steps in a row. */
export function Steps({ steps, current, label, tone = "blue", compact = false, ground = "card", className }: StepsProps) {
  const total = steps.length;
  // A position that is not a number (NaN from a failed lookup) is no reading: every step is drawn as not begun and the words say so.
  const known = Number.isFinite(current);
  const at = known ? Math.floor(current) : -1;
  const summary = label ?? (!known ? `进度：没有读到，共 ${total} 步` : at >= total ? `进度：${total} 步都已完成` : at < 0 ? `进度：还没有开始，共 ${total} 步` : `进度：${steps[at]?.label}，第 ${at + 1} 步，共 ${total} 步`);
  return (
    <ol aria-label={summary} data-figure="steps" className={cn("grid", className)} style={toneStyle(tone, groundStyle(ground, { gridTemplateColumns: `repeat(${Math.max(1, total)}, minmax(0, 1fr))` }))}>
      {steps.map((step, index) => {
        const state = index < at ? "done" : index === at ? "current" : "todo";
        return (
          <li key={index} data-state={state} aria-current={state === "current" ? "step" : undefined}
            className={cn("relative flex flex-col items-center gap-1.5 text-center", compact ? "text-caption" : "text-label", state === "todo" ? "text-muted-foreground" : "text-foreground",
              "before:absolute before:right-1/2 before:h-0.5 before:w-full before:content-[''] first:before:hidden", compact ? "before:top-[7px]" : "before:top-[10px]",
              state === "todo" ? "before:bg-line-strong" : "before:bg-(--tone)")}>
            {/* Above every connector: the next step's starts at this dot's centre and comes later in the tree. */}
            <span aria-hidden="true" className={cn("relative z-[1] box-border flex items-center justify-center rounded-full border-2", compact ? "size-4" : "size-[22px]",
              state === "done" ? "tone-fill tone-edge text-on-role" : state === "current" ? "ground-fill tone-edge glow-current" : "ground-fill border-line-strong")}>
              {state === "done" && !compact && <Icon name="check" size={12} strokeWidth={3} />}
            </span>
            <span>{step.label}<span className="sr-only">，{stepWords[state]}</span></span>
            {step.note && !compact && <span className="text-caption text-muted-foreground">{step.note}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export interface Waypoint {
  /** The name under the node, for example a milestone's short name. */
  label: string;
  /** A second line under the name, in the node's tone, for example 12-04 · 等你回看. */
  note?: string | undefined;
  /** The node's colour: a state tone for a state, a role tone for a duty. Ink by default. */
  tone?: Tone | undefined;
  /** A filled node; hollow (the surface behind it showing through a ring in the tone) otherwise. What filled means is the caller's to say. */
  filled?: boolean | undefined;
  /** Words added to the spoken name after this node's label and note only, for what the fill or the colour says, for example 任务全部关闭. */
  description?: string | undefined;
}

export interface WaypointsProps {
  /** The nodes in order, left to right. */
  points: readonly Waypoint[];
  /** What the path is, for example 七个里程碑按到期日排开. Each node's label, note and description are added to it for a screen reader. */
  label: string;
  /** The least width of one node (a CSS length). Below that the path scrolls sideways instead of squeezing the names; 6.5rem by default. */
  minPointWidth?: string | undefined;
  /** The surface the path sits on, so the hollow nodes take its colour. A card by default. */
  ground?: Ground | undefined;
  className?: string | undefined;
}

/**
 * Stations on one line, evenly spaced: where a set of things stands, each node in its own tone, filled or hollow, with a name and a second line
 * under it. Unlike Steps there is no single current position (every node says its own state); unlike TimeAxis nodes are not placed by date, so two
 * on the same day sit side by side instead of on top of each other. No node glows: nothing here is "now".
 */
export function Waypoints({ points, label, minPointWidth = "6.5rem", ground = "card", className }: WaypointsProps) {
  const spoken = points.map(point => [point.label, point.note, point.description].filter(text => text?.trim()).join("，"));
  const name = points.length ? `${label}：${spoken.join("；")}` : `${label}：没有节点`;
  const last = points.length - 1;
  return (
    // Two layers: the outer box scrolls and takes the keyboard focus (so the arrow keys move a path wider than the screen); the figure inside is the
    // one image a screen reader names. An element with role="img" is never itself focusable.
    <div tabIndex={0} data-figure-scroll="" className={cn("overflow-x-auto rounded-sm outline-none focus-visible:shadow-[var(--focus-ring)]", className)} style={groundStyle(ground)}>
    <div role="img" aria-label={name} data-figure="waypoints" data-unread={points.length ? undefined : ""}>
      {points.length ? (
        <div className="grid pb-1" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(${minPointWidth}, 1fr))` }}>
          {points.map((point, index) => (
            <div key={index} data-point="" data-filled={point.filled ? "" : undefined} data-tone={point.tone ?? "ink"} style={toneStyle(point.tone ?? "ink")}
              className="flex min-w-0 flex-col items-center gap-2 px-1.5 text-center">
              <span aria-hidden="true" className="flex items-center self-stretch">
                <span className={cn("h-0.5 flex-1", index > 0 && "bg-line-strong")} />
                <span className={cn("box-border size-[18px] shrink-0 rounded-full border-2 tone-edge", point.filled ? "tone-fill" : "ground-fill")} />
                <span className={cn("h-0.5 flex-1", index < last && "bg-line-strong")} />
              </span>
              <span className="text-caption font-medium leading-(--leading-tight) text-foreground [overflow-wrap:anywhere]">{point.label}</span>
              {point.note && <span className={cn("text-caption leading-(--leading-tight)", point.tone === "idle" || !point.tone ? "text-muted-foreground" : "tone-ink")}>{point.note}</span>}
            </div>
          ))}
        </div>
      ) : <span className="mt-2 block h-0 border-t-2 border-dashed border-figure-rest" />}
    </div>
    </div>
  );
}

export interface TimeMark {
  /** Where it falls, in the same unit as `start` and `end` (a day number, a timestamp). */
  at: number;
  /** The date as drawn above the dot, for example 12-02. */
  label: string;
  tone?: Tone | undefined;
  /** The one the reader is working towards now: a filled, glowing dot. */
  current?: boolean | undefined;
  /** Draw the dot without its date, where dates would run into each other. */
  hideLabel?: boolean | undefined;
  /**
   * What is wrong with it, in a few words, for example 没人在推. The mark stays the hollow circle the drawing gives every date (the caller colours
   * it amber); the words are added to the axis's spoken name after the mark's date, and the milestone's row says them in text.
   */
  flagged?: string | undefined;
}

export interface TimeAxisProps {
  /** The left and right ends of the axis. */
  start: number;
  end: number;
  marks: readonly TimeMark[];
  /** Everything the axis shows, in words: the figure is an image to a screen reader. */
  label: string;
  /** Where today falls; a diamond marks it. Omit to draw no today mark. */
  today?: number | undefined;
  /** The word over the diamond. */
  todayLabel?: string | undefined;
  /** The smaller axis for a narrow screen. */
  compact?: boolean | undefined;
  /** The surface the axis sits on, so the hollow dots take its colour. A card by default. */
  ground?: Ground | undefined;
  className?: string | undefined;
}

/** Dates against today on one line: milestones and when each falls due. */
export function TimeAxis({ start, end, marks, label, today, todayLabel = "今天", compact = false, ground = "card", className }: TimeAxisProps) {
  // Ends that are not finite numbers are no reading of the span: there is no place to put anything, so the line is drawn dashed and bare
  // rather than with today and every date piled at its start.
  const ranged = Number.isFinite(start) && Number.isFinite(end);
  const span = ranged ? end - start : 0;
  const left = (at: number) => `${span > 0 ? Math.min(100, Math.max(0, ((at - start) / span) * 100)) : 0}%`;
  // A mark without a position (not a finite number) is not drawn: it has no place on the line, and a guess would be a made-up date.
  const placed = ranged ? marks.filter(item => Number.isFinite(item.at)) : [];
  // What a flagged mark means is said by the figure itself, after the caller's words, so it cannot be left out of the name.
  const name = !ranged ? `${label}：时间范围没有读到` : `${label}${placed.filter(item => item.flagged).map(item => `；${item.label} ${item.flagged}`).join("")}`;
  const mark = cn("absolute top-0 flex -translate-x-1/2 flex-col items-center whitespace-nowrap", compact ? "gap-1.5" : "gap-[11px]");
  const text = cn("flex items-center leading-(--leading-tight)", compact ? "h-4" : "h-5");
  return (
    <div role="img" aria-label={name} data-figure="time-axis" data-unread={ranged ? undefined : ""} className={cn("relative", compact ? "ml-[22px] mr-[18px] h-10" : "ml-[46px] mr-[30px] h-14", className)} style={groundStyle(ground)}>
      <span className={cn("absolute", ranged ? "h-0.5 rounded-full bg-line-strong" : "h-0 border-t-2 border-dashed border-figure-rest", compact ? "-left-[22px] -right-[18px] top-7" : "-left-[46px] -right-[30px] top-[37px]")} />
      {ranged && today !== undefined && Number.isFinite(today) && (
        <span data-mark="today" className={cn(mark, "text-caption text-muted-foreground")} style={{ left: left(today) }}>
          <span className={text}>{todayLabel}</span>
          <span className={cn("rotate-45 rounded-(--radius-unit) bg-foreground", compact ? "size-2.5" : "size-3")} />
        </span>
      )}
      {placed.map((item, index) => (
        <span key={index} data-mark={item.current ? "current" : "date"} data-flagged={item.flagged ? "" : undefined} style={toneStyle(item.tone ?? "blue", { left: left(item.at) })}
          className={cn(mark, "font-numeric font-semibold", compact ? "text-caption" : "text-small", item.current ? "text-foreground" : "text-text-secondary")}>
          <span className={cn(text, item.hideLabel && "invisible")}>{item.label}</span>
          <span className={cn("box-border rounded-full", item.current
            ? cn("tone-fill glow-current -mt-0.5", compact ? "size-3.5" : "size-4")
            : cn("ground-fill tone-edge border-[3px]", compact ? "size-2.5" : "size-3"))} />
        </span>
      ))}
    </div>
  );
}

export interface TimelineItem {
  /** Who did it: an avatar of about 24px. */
  avatar?: React.ReactNode;
  /** What happened, as a sentence; put the name in bold. */
  title: React.ReactNode;
  /** When, or another short second line. */
  meta?: React.ReactNode;
  /** The event still going on. Its mark turns, in the tone, in place of the avatar. */
  current?: boolean | undefined;
  /** The colour of the turning mark: the duty colour of whoever is doing it. The running blue by default. */
  tone?: Tone | undefined;
}

export interface TimelineProps {
  /** Events in order, oldest first. */
  items: readonly TimelineItem[];
  /** A name for the list, for example 进展. */
  label?: string | undefined;
  className?: string | undefined;
}

/** What happened in order and who did it, top to bottom, the event in progress last. */
export function Timeline({ items, label, className }: TimelineProps) {
  return (
    <ol aria-label={label} data-figure="timeline" className={cn("flex flex-col", className)}>
      {items.map((item, index) => (
        <li key={index} aria-current={item.current ? "step" : undefined}
          className="relative flex items-start gap-3 pb-4 before:absolute before:bottom-0.5 before:left-[11px] before:top-[26px] before:w-0.5 before:rounded-full before:bg-line-strong before:content-[''] last:pb-0 last:before:hidden">
          <span className="flex size-6 shrink-0 items-center justify-center">
            {item.current
              ? <span aria-hidden="true" className="tone-fill flex size-6 items-center justify-center rounded-full text-on-role" style={toneStyle(item.tone ?? "running")}><Icon name="progress" size={14} strokeWidth={2.2} spin /></span>
              : item.avatar}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className={cn(item.current && "font-semibold text-running")}>{item.current && <span className="sr-only">进行中：</span>}{item.title}</span>
            {item.meta && <span className="text-caption text-muted-foreground">{item.meta}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
