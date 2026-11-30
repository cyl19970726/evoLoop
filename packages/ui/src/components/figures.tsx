import * as React from "react";
import { cn } from "../lib/cn";
import { toneStyle, type Tone } from "../lib/tone";

/*
 * Quantities as figures (docs/frontend/visual-language-design.md): a ring for how full, a bar for how much of a limit, columns
 * for the last days, a stacked bar for a total split between several, small squares for a count of few.
 *
 * Rules they share:
 * - Each figure is one real reading. `label` says that reading in words and is required: the figure is an image to a screen reader.
 * - No reading is drawn as no reading (`null`): a dashed outline, never a zero that looks measured.
 * - A figure grows from zero when it first appears. When its reading changes (the data was read again) it moves from the last
 *   reading to the new one and does not go back to zero, so a re-read that changes nothing moves nothing. The moving part
 *   therefore keeps its place in the tree: its key never depends on the reading. Nothing loops; 减少动态效果 turns all of it off.
 */

const clamp = (percent: number) => Math.min(100, Math.max(0, percent));

export interface RingProps {
  /** How full, 0 to 100. `null` when there is no reading. */
  percent: number | null;
  /** The reading in words, for example 上下文已用 62%. */
  label: string;
  tone?: Tone | undefined;
  /** Pixel size; 88 in a side panel. */
  size?: number | undefined;
  /** What stands in the middle; the rounded percentage by default. */
  children?: React.ReactNode;
  className?: string | undefined;
}

/** How full something is, as a ring: context used, a share of a quota. */
export function Ring({ percent, label, tone = "blue", size = 88, children, className }: RingProps) {
  const reading = percent === null ? null : clamp(percent);
  return (
    <span role="img" aria-label={label} data-figure="ring" className={cn("relative inline-flex shrink-0 items-center justify-center", className)} style={toneStyle(tone, { width: size, height: size })}>
      <svg aria-hidden="true" viewBox="0 0 80 80" width={size} height={size} fill="none" className="absolute inset-0 overflow-visible">
        {reading === null
          ? <circle cx="40" cy="40" r="32" stroke="var(--border-strong)" strokeWidth={2} strokeDasharray="4 4" />
          : <circle cx="40" cy="40" r="32" stroke="var(--border-strong)" strokeWidth={8} />}
        {reading !== null && reading > 0 && <circle cx="40" cy="40" r="32" pathLength={100} strokeWidth={8} strokeLinecap="round"
          transform="rotate(-90 40 40)" className="tone-stroke glow-arc figure-arc" style={{ strokeDasharray: `${reading} 100` }} />}
      </svg>
      <span aria-hidden="true" className="relative font-numeric font-semibold leading-(--leading-tight) text-foreground" style={{ fontSize: size * 0.25 }}>
        {children ?? (reading === null ? "—" : `${Math.round(reading)}%`)}
      </span>
    </span>
  );
}

export interface MeterProps {
  /** How much of the limit, 0 to 100. `null` when there is no reading. */
  percent: number | null;
  /** The reading in words, for example 用了今天上限的 43%. */
  label: string;
  tone?: Tone | undefined;
  /** 6px instead of 8, for a bar inside a table row. */
  thin?: boolean | undefined;
  className?: string | undefined;
}

/** How much of a limit is used, as a bar. It fills the width it is given. */
export function Meter({ percent, label, tone = "blue", thin = false, className }: MeterProps) {
  const reading = percent === null ? null : clamp(percent);
  return (
    <span role="img" aria-label={label} data-figure="meter" style={toneStyle(tone)}
      className={cn("block overflow-hidden rounded-full", thin ? "h-1.5" : "h-2", reading === null ? "border border-dashed border-line-strong" : "bg-line-strong", className)}>
      {reading !== null && <span className="tone-fill figure-grow-x block h-full rounded-full" style={{ width: `${reading}%` }} />}
    </span>
  );
}

export interface DayBarsProps {
  /** One number per day, oldest first. */
  values: readonly number[];
  /** The reading in words, for example 最近 7 天的用量，今天在最右. */
  label: string;
  /** The column that is "now", lit in the tone. The last one by default; `null` lights none. */
  current?: number | null | undefined;
  /** The value a full-height column stands for. The largest value by default. */
  max?: number | undefined;
  tone?: Tone | undefined;
  /** Pixel height; 40 in a side panel. */
  height?: number | undefined;
  className?: string | undefined;
}

/** The last days side by side as columns, today lit: seven days of usage. */
export function DayBars({ values, label, current, max, tone = "blue", height = 40, className }: DayBarsProps) {
  const top = Math.max(max ?? 0, ...values, 0);
  const now = current === undefined ? values.length - 1 : current;
  return (
    <span role="img" aria-label={label} data-figure="day-bars" className={cn("flex items-end gap-[5px]", className)} style={toneStyle(tone, { height })}>
      {values.map((value, index) => (
        <span key={index} data-now={index === now ? "" : undefined}
          className={cn("figure-grow-y flex-1 rounded-t-(--radius-bar)", index === now ? "tone-fill glow-now" : "bg-line-strong")}
          style={{ height: `${top > 0 ? clamp((value / top) * 100) : 0}%`, animationDelay: `${index * 30}ms` }} />
      ))}
    </span>
  );
}

export interface StackedSegment {
  value: number;
  tone: Tone;
  /** The name beside the number in the legend, for example 运行中. */
  label?: string | undefined;
  /** Draw this stretch as amber stripes: the part past its date. */
  overdue?: boolean | undefined;
}

export interface StackedBarProps {
  segments: readonly StackedSegment[];
  /** The reading in words, for example 9 个智能体：4 个运行中，1 个等你，4 个空闲. */
  label: string;
  /** What the full width stands for. The sum of the segments by default; larger leaves the rest of the track empty. */
  total?: number | undefined;
  /** 8px with the stretches touching, for a span of time; 12px with a gap between them by default. */
  thin?: boolean | undefined;
  /** List each segment's number and name under the bar. */
  legend?: boolean | undefined;
  className?: string | undefined;
}

/** A total split between several, in one bar: agents by state, today's usage by who. */
export function StackedBar({ segments, label, total, thin = false, legend = false, className }: StackedBarProps) {
  const sum = segments.reduce((all, segment) => all + Math.max(0, segment.value), 0);
  const whole = Math.max(total ?? 0, sum);
  return (
    <div data-figure="stacked-bar" className={cn("flex flex-col gap-2.5", className)}>
      <span role="img" aria-label={label} className={cn("flex overflow-hidden rounded-full bg-line-strong", thin ? "h-2" : "h-3 gap-0.5")}>
        {whole > 0 && segments.map((segment, index) => segment.value > 0 && (
          <span key={index} data-tone={segment.overdue ? "overdue" : segment.tone} className={cn("figure-grow-x", segment.overdue ? "overdue-bar" : "tone-fill")}
            style={toneStyle(segment.tone, { width: `${(segment.value / whole) * 100}%` })} />
        ))}
      </span>
      {legend && (
        <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-caption text-text-secondary">
          {segments.map((segment, index) => (
            <span key={index} className="inline-flex items-center gap-1.5" style={toneStyle(segment.tone)}>
              <span aria-hidden="true" className={cn("size-2 rounded-(--radius-unit)", segment.overdue ? "overdue-unit" : "tone-fill")} />
              <b className="font-numeric text-figure font-semibold text-foreground">{segment.value}</b>{segment.label}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

export interface UnitGridProps {
  /** How many squares there are in all. For counts of a few dozen at most; use a Meter beyond that. */
  total: number;
  /** How many of them are lit, from the first. */
  filled: number;
  /** The reading in words, for example 24 项未关闭任务里 6 项在推进. */
  label: string;
  /** Light the squares as amber stripes instead of the tone: the ones past their date. */
  overdue?: boolean | undefined;
  tone?: Tone | undefined;
  /** Squares per row; twelve by default, or all of them in one row when there are fewer. */
  columns?: number | undefined;
  /** Pixel size of one square; 8, or 7 on a narrow screen. */
  size?: number | undefined;
  className?: string | undefined;
}

const mostUnits = 144;

/** A count of few as small squares, some of them lit: 6 of 24 tasks moving, 7 of 9 duties past review. */
export function UnitGrid({ total, filled, label, overdue = false, tone = "blue", columns, size = 8, className }: UnitGridProps) {
  const count = Math.min(mostUnits, Math.max(0, Math.floor(total)));
  const lit = Math.min(count, Math.max(0, Math.floor(filled)));
  return (
    <span role="img" aria-label={label} data-figure="unit-grid" className={cn("inline-grid shrink-0 gap-[3px]", className)}
      style={toneStyle(tone, { gridTemplateColumns: `repeat(${Math.max(1, columns ?? Math.min(count, 12))}, ${size}px)` })}>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} data-lit={index < lit ? "" : undefined}
          className={cn("rounded-(--radius-unit)", index < lit ? cn("figure-pop", overdue ? "overdue-unit" : "tone-fill glow-unit") : "bg-line-strong")} style={{ width: size, height: size }} />
      ))}
    </span>
  );
}
