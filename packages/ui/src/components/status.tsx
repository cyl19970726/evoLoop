import * as React from "react";
import { cn } from "../lib/cn";
import { Icon, type IconName } from "./icon";
import { toneColor, type Tone } from "../lib/tone";

/** The status table in docs/frontend/foundations.md. Business states map onto these tones in the workbench's shared layer. */
export type StatusTone = "progress" | "done" | "waiting" | "blocked" | "idle" | "unknown" | "history";

// A status is a small icon (or a dot) in the status hue followed by plain text: no filled capsule. Colour never carries the meaning alone.
// Running keeps its own blue (--running), apart from the green of links; done is neutral grey. The marks are the canvas's own icons with the 2.4 line
// of its small status marks, so a row's state and the figures around it are drawn with one hand.
const tones: Record<StatusTone, { iconClass: string; icon?: IconName; spin?: boolean; hollow?: boolean }> = {
  progress: { iconClass: "text-running", icon: "progress", spin: true },
  done: { iconClass: "text-done", icon: "check" },
  waiting: { iconClass: "text-warning", icon: "clock" },
  blocked: { iconClass: "text-destructive", icon: "warning" },
  // 待办: a hollow dot, so it is not mistaken for 完成.
  idle: { iconClass: "text-text-secondary", hollow: true },
  // 未知: a question mark.
  unknown: { iconClass: "text-muted-foreground", icon: "help" },
  history: { iconClass: "text-muted-foreground", hollow: true },
};

export interface StatusTagProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone: StatusTone;
  /** A page can choose a different hue for the existing mark. */
  indicatorTone?: Tone | undefined;
  /** Two to four characters, for example 待验收. Colour never carries the meaning alone. */
  label: string;
  /** Optional second part, for example the reason after 受阻. */
  detail?: string | undefined;
}

export function StatusTag({ tone, indicatorTone, label, detail, className, ...props }: StatusTagProps) {
  const { iconClass, icon, spin, hollow } = tones[tone];
  const color = indicatorTone ? { color: toneColor(indicatorTone) } : undefined;
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1 py-0.5 text-caption font-medium leading-(--leading-body) text-text-secondary", className)} data-tone={tone} {...props}>
      {icon && <Icon name={icon} size={12} strokeWidth={2.4} spin={spin} className={iconClass} style={color} />}
      {hollow && <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full border border-current", iconClass)} style={color} />}
      <span className="truncate">{detail ? `${label} · ${detail}` : label}</span>
    </span>
  );
}

/** Counts, kinds and short marks. Neutral only: a badge never states a status. */
export function Badge({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("inline-flex items-center justify-center text-caption leading-(--leading-body) text-text-secondary tabular-nums", className)} {...props} />;
}

const dot = "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-caption font-semibold leading-(--leading-tight) tabular-nums";

/**
 * The small count on 待我处理 and similar entries. `null` is a count that cannot be checked right now: a muted question
 * mark (the status table's 未知) instead of a number that may be wrong, named 数目待核对 for screen readers and on hover.
 */
// The badge of the drawings (`.badge`): 19px, the narrow numerals, ringed in the shell colour so it can hang over the corner of a space's tile.
const badge = "inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-full px-[5px] font-numeric text-label font-semibold leading-(--leading-tight) tabular-nums shadow-[0_0_0_2px_var(--surface-sunken)]";

export function CountDot({ count, variant = "dot", className }: { count: number | null; variant?: "dot" | "badge"; className?: string }) {
  const shape = variant === "badge" ? badge : dot;
  if (count === null) return <span title="数目待核对" data-count="unknown" className={cn(shape, "bg-field text-muted-foreground", className)}>
    <span aria-hidden="true">?</span><span className="sr-only">数目待核对</span></span>;
  if (count <= 0) return null;
  return <span data-count-variant={variant} className={cn(shape, "bg-count-bg text-count-fg", className)}>{count > 99 ? "99+" : count}</span>;
}

export type NoticeTone = "info" | "waiting" | "error";

const noticeTones: Record<NoticeTone, string> = {
  info: "bg-muted text-foreground",
  waiting: "bg-warning-soft text-foreground",
  error: "bg-danger-soft text-foreground",
};
const noticeTitle: Record<NoticeTone, string> = { info: "text-primary", waiting: "text-warning", error: "text-destructive" };

export interface NoticeProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: NoticeTone | undefined;
  title?: React.ReactNode | undefined;
  action?: React.ReactNode | undefined;
}

/** An in-page note. It never stands in for an empty state. */
export function Notice({ tone = "info", title, action, children, className, ...props }: NoticeProps) {
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("flex items-start gap-3 rounded-lg px-4 py-3 text-label leading-(--leading-body)", noticeTones[tone], className)} {...props}>
      <div className="min-w-0 flex-1">
        {title && <p className={cn("m-0 font-semibold", noticeTitle[tone])}>{title}</p>}
        {children && <div className="text-text-secondary">{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
