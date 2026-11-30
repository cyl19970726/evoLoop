import * as React from "react";
import { cn } from "../lib/cn";
import { toneStyle, type Tone } from "../lib/tone";

/*
 * Quantities as figures (docs/frontend/visual-language-design.md): a ring for how full, a bar for how much of a limit, columns
 * for the last days, a stacked bar for a total split between several, small squares for a count of few.
 *
 * Rules they share:
 * - Each figure is one real reading. `label` says what the figure is and is required: the figure is an image to a screen reader.
 *   Where a figure holds several numbers (columns, a stacked bar) it adds them to that name itself.
 * - No reading is drawn as no reading: a dashed outline, never a zero that looks measured. `null` is no reading, and so is any
 *   number that is not finite (NaN from 0/0, Infinity): a figure never draws one of those as if it were measured.
 * - A figure grows from zero the first time it appears, and only then. When its reading changes (the data was read again) it
 *   moves from the last reading to the new one without going back to zero, whether or not its row changed place in the same
 *   update; a panel hidden and shown again stays at its reading. Nothing loops; 减少动态效果 turns all of it off.
 */

/** A number a figure can draw; anything else is no reading. */
const reading = (value: number | null | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const clamp = (percent: number) => Math.min(100, Math.max(0, percent));
const noReading = "无读数";
/** A reading as it is said and printed: a whole number as it is, any other to two places, so 0.1 + 0.2 is 0.3 and not 0.30000000000000004. */
const say = (value: number) => String(Number.isInteger(value) ? value : Math.round(value * 100) / 100);

/** A tone a lit part can take. Not `idle`: the idle grey is too close to a figure's unlit part to tell the two apart. */
export type LitTone = Exclude<Tone, "idle">;

/**
 * The first growth is a CSS animation, and CSS plays an animation again whenever its node is moved in the tree (a keyed list
 * that changes order) or shown again after `display: none`. So the class that carries the growth is dropped once it has played,
 * or at once when nothing plays (减少动态效果). After that only the transition to a new reading is left on the node.
 * This relies on the component being mounted before its animation ends, which is so in a page rendered in the browser, as the
 * workbench is; markup rendered on a server and hydrated after the animation has ended would keep the class.
 */
function useGrowOnce<T extends Element>() {
  const ref = React.useRef<T | null>(null);
  const [grown, setGrown] = React.useState(false);
  React.useEffect(() => {
    const node = ref.current;
    if (node && getComputedStyle(node).animationName === "none") setGrown(true);
  }, []);
  const onAnimationEnd = React.useCallback((event: React.AnimationEvent<T>) => { if (event.target === event.currentTarget) setGrown(true); }, []);
  return { ref, grown, onAnimationEnd };
}

/**
 * The reading a moving part shows: the one it is given, one step behind. A reading that changes in the same update that moves
 * its row (a list sorted by the reading) would otherwise reach the node before the row is moved, and the browser starts no
 * transition on a node moved after its style changed: the bar jumped. So the update that moves the row still draws the old
 * reading, and the new one follows in a second pass, after the move. In Chrome that second pass is enough; the style is read
 * in between so that the move from the old reading does not depend on a browser keeping a moved node's style.
 */
function useSettled<T extends Element>(ref: React.RefObject<T | null>, value: number): number {
  const [shown, setShown] = React.useState(value);
  React.useLayoutEffect(() => {
    if (shown === value) return;
    if (ref.current) void getComputedStyle(ref.current).opacity;
    setShown(value);
  }, [ref, shown, value]);
  return shown;
}

/** A part that grows along the row to `extent` percent: the fill of a meter, a stretch of a stacked bar. */
function Stretch({ extent, className, style, ...props }: { extent: number } & React.HTMLAttributes<HTMLSpanElement>) {
  const { ref, grown, onAnimationEnd } = useGrowOnce<HTMLSpanElement>();
  const shown = useSettled(ref, extent);
  return <span ref={ref} onAnimationEnd={onAnimationEnd} className={cn("figure-move-x", !grown && "figure-grow-x", className)} style={{ ...style, width: `${shown}%` }} {...props} />;
}

/** A column that grows upward to `extent` percent. */
function Column({ extent, className, style, ...props }: { extent: number } & React.HTMLAttributes<HTMLSpanElement>) {
  const { ref, grown, onAnimationEnd } = useGrowOnce<HTMLSpanElement>();
  const shown = useSettled(ref, extent);
  return <span ref={ref} onAnimationEnd={onAnimationEnd} className={cn("figure-move-y", !grown && "figure-grow-y", className)} style={{ height: `${shown}%`, ...style }} {...props} />;
}

/**
 * The arc of a ring, `length` percent of the turn. It stays in the tree at zero, hidden, so that a reading that comes back from
 * zero moves there from zero as a bar does; taken out at zero, it would come back already at its length.
 */
function Arc({ length }: { length: number }) {
  const { ref, grown, onAnimationEnd } = useGrowOnce<SVGCircleElement>();
  const shown = useSettled(ref, length);
  return <circle ref={ref} onAnimationEnd={onAnimationEnd} data-empty={shown > 0 ? undefined : ""} cx="40" cy="40" r="32" pathLength={100} strokeWidth={8} strokeLinecap="round"
    transform="rotate(-90 40 40)" className={cn("tone-stroke glow-arc figure-move-arc", !grown && "figure-arc")} style={{ strokeDasharray: `${shown} 100` }} />;
}

export interface RingProps {
  /** How full, in percent. `null`, or a number that is not finite, when there is no reading. */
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
  const value = reading(percent);
  return (
    <span role="img" aria-label={label} data-figure="ring" className={cn("relative inline-flex shrink-0 items-center justify-center", className)} style={toneStyle(tone, { width: size, height: size })}>
      <svg aria-hidden="true" viewBox="0 0 80 80" width={size} height={size} fill="none" className="absolute inset-0 overflow-visible">
        {value === null
          ? <circle cx="40" cy="40" r="32" stroke="var(--figure-rest)" strokeWidth={2} strokeDasharray="4 4" />
          : <circle cx="40" cy="40" r="32" stroke="var(--border-strong)" strokeWidth={8} />}
        {value !== null && <Arc length={clamp(value)} />}
      </svg>
      {/* The number is the reading itself: past 100 the arc is full and the number still says how far past, as the label does. */}
      <span aria-hidden="true" className="relative font-numeric font-semibold leading-(--leading-tight) text-foreground" style={{ fontSize: size * 0.25 }}>
        {children ?? (value === null ? "—" : `${Math.round(value)}%`)}
      </span>
    </span>
  );
}

export interface MeterProps {
  /** How much of the limit, in percent. `null`, or a number that is not finite, when there is no reading. */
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
  const value = reading(percent);
  return (
    <span role="img" aria-label={label} data-figure="meter" style={toneStyle(tone)}
      className={cn("block overflow-hidden rounded-full", thin ? "h-1.5" : "h-2", value === null ? "border border-dashed border-figure-rest" : "bg-line-strong", className)}>
      {value !== null && <Stretch extent={clamp(value)} className="tone-fill block h-full rounded-full" />}
    </span>
  );
}

export interface DayBarsProps {
  /** One number per day, oldest first. `null`, or a number that is not finite, is a day without a reading. */
  values: readonly (number | null)[];
  /** What the columns are, for example 最近 7 天的用量（万 token），今天在最右. The numbers are added to it for screen readers. */
  label: string;
  /** The column that is "now", lit in the tone. The last one by default; `null` lights none. */
  current?: number | null | undefined;
  /** The value a full-height column stands for. The largest value by default. */
  max?: number | undefined;
  tone?: LitTone | undefined;
  /** Pixel height; 40 in a side panel. */
  height?: number | undefined;
  className?: string | undefined;
}

/** The last days side by side as columns, today lit: seven days of usage. */
export function DayBars({ values, label, current, max, tone = "blue", height = 40, className }: DayBarsProps) {
  const days = values.map(reading);
  const top = Math.max(reading(max) ?? 0, ...days.map(day => day ?? 0), 0);
  const now = current === undefined ? days.length - 1 : current;
  const name = days.length ? `${label}：${days.map(day => (day === null ? noReading : say(day))).join("、")}` : label;
  return (
    <span role="img" aria-label={name} data-figure="day-bars" className={cn("flex items-end gap-[5px]", className)} style={toneStyle(tone, { height })}>
      {days.map((day, index) => day === null
        // A day without a reading: a dashed mark on the baseline, not a column of no height (that is a reading of zero).
        ? <span key={index} data-no-reading="" className="h-0 flex-1 border-t border-dashed border-figure-rest" />
        : <Column key={index} extent={top > 0 ? clamp((day / top) * 100) : 0} data-now={index === now ? "" : undefined}
            className={cn("flex-1 rounded-t-(--radius-bar)", index === now ? "tone-fill glow-now" : "bg-figure-rest")} style={{ animationDelay: `${index * 30}ms` }} />)}
    </span>
  );
}

export interface StackedSegment {
  /** How much of the whole. `null`, or a number that is not finite, is a part without a reading: it takes no room in the bar. */
  value: number | null;
  tone: Tone;
  /** The name beside the number in the legend and in the spoken name, for example 运行中. */
  label?: string | undefined;
  /** Draw this stretch as amber stripes: the part past its date. */
  overdue?: boolean | undefined;
}

export interface StackedBarProps {
  segments: readonly StackedSegment[];
  /** What the bar is, for example 9 个智能体的状态. Each segment's name and number are added to it for screen readers. */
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
  const parts = segments.map(segment => ({ ...segment, value: reading(segment.value) }));
  const missing = parts.filter(part => part.value === null).length;
  // Every part unread is no reading of the whole: a dashed bar, as a Meter has, not the empty track of parts that are all zero.
  const unread = parts.length > 0 && missing === parts.length;
  const sum = parts.reduce((all, part) => all + Math.max(0, part.value ?? 0), 0);
  const whole = Math.max(reading(total) ?? 0, sum);
  const name = parts.length
    ? `${label}：${parts.map(part => `${part.label ? `${part.label} ` : ""}${part.value === null ? noReading : say(part.value)}`).join("、")}${missing ? `（${missing} 项没有读数）` : ""}`
    : label;
  return (
    <div data-figure="stacked-bar" className={cn("flex flex-col gap-2.5", className)}>
      <span role="img" aria-label={name} data-unread={unread ? "" : undefined}
        className={cn("flex overflow-hidden rounded-full", thin ? "h-2" : "h-3 gap-0.5", unread ? "border border-dashed border-figure-rest" : "bg-line-strong")}>
        {whole > 0 && parts.map((part, index) => part.value !== null && part.value > 0 && (
          <Stretch key={index} extent={(part.value / whole) * 100} data-tone={part.overdue ? "overdue" : part.tone} className={part.overdue ? "overdue-bar" : "tone-fill"} style={toneStyle(part.tone)} />
        ))}
        {/* Some parts unread: the others must not look like the whole. A dashed gap after them says something is not counted. */}
        {missing > 0 && !unread && <span key="missing" data-missing="" className="ground-fill box-border w-3 flex-none border border-dashed border-figure-rest" />}
      </span>
      {legend && (
        <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-caption text-text-secondary">
          {parts.map((part, index) => (
            <span key={index} className="inline-flex items-center gap-1.5" style={toneStyle(part.tone)}>
              <span aria-hidden="true" className={cn("size-2 rounded-(--radius-unit)", part.overdue ? "overdue-unit" : "tone-fill")} />
              <b className="font-numeric text-figure font-semibold text-foreground">{part.value === null ? "—" : say(part.value)}</b>{part.label}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

export interface UnitGridProps {
  /** How many there are in all. One square each up to 144; beyond that the squares show the share, so use a Meter for large counts. */
  total: number;
  /** How many of them are lit, from the first. `null`, or a number that is not finite, when there is no reading. */
  filled: number | null;
  /** The reading in words, for example 24 项未关闭任务里 6 项在推进. */
  label: string;
  /** Light the squares as amber stripes instead of the tone: the ones past their date. */
  overdue?: boolean | undefined;
  tone?: LitTone | undefined;
  /** Squares per row; twelve by default, or all of them in one row when there are fewer. */
  columns?: number | undefined;
  /** Pixel size of one square; 8, or 7 on a narrow screen. */
  size?: number | undefined;
  className?: string | undefined;
}

const mostUnits = 144;

/** One square. It pops when it lights up, once: a square already lit stays as it is when the grid moves or is shown again. */
function Unit({ lit, overdue, known, size }: { lit: boolean; overdue: boolean; known: boolean; size: number }) {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const [popped, setPopped] = React.useState(false);
  React.useEffect(() => {
    if (!lit) { setPopped(false); return; }
    // Nothing plays (减少动态效果): the pop is over at once, so that turning the setting off later does not start one on a square long lit.
    if (ref.current && getComputedStyle(ref.current).animationName === "none") setPopped(true);
  }, [lit]);
  return <span ref={ref} data-lit={lit ? "" : undefined} onAnimationEnd={() => setPopped(true)} style={{ width: size, height: size }}
    className={cn("rounded-(--radius-unit)", lit ? cn(!popped && "figure-pop", overdue ? "overdue-unit" : "tone-fill glow-unit") : known ? "bg-figure-rest" : "border border-dashed border-figure-rest")} />;
}

/** A count of few as small squares, some of them lit: 6 of 24 tasks moving, 7 of 9 duties past review. */
export function UnitGrid({ total, filled, label, overdue = false, tone = "blue", columns, size = 8, className }: UnitGridProps) {
  const whole = reading(total);
  const all = Math.max(0, Math.floor(whole ?? 0));
  // Not knowing how many there are is one dashed square, not an empty space that reads as none.
  const count = whole === null ? 1 : Math.min(mostUnits, all);
  const some = whole === null ? null : reading(filled);
  const part = some === null ? 0 : Math.min(all, Math.max(0, Math.floor(some)));
  // One square each while they fit. Past that the grid shows the share, and never rounds some to none or less than all to all.
  const lit = all <= mostUnits ? part : part === 0 ? 0 : part === all ? count : Math.min(count - 1, Math.max(1, Math.round((part / all) * count)));
  return (
    <span role="img" aria-label={label} data-figure="unit-grid" className={cn("inline-grid shrink-0 gap-[3px]", className)}
      style={toneStyle(tone, { gridTemplateColumns: `repeat(${Math.max(1, columns ?? Math.min(count, 12))}, ${size}px)` })}>
      {Array.from({ length: count }, (_, index) => <Unit key={index} lit={index < lit} overdue={overdue} known={some !== null} size={size} />)}
    </span>
  );
}
