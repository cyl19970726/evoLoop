import * as React from "react";
import { cn } from "../lib/cn";
import { toneStyle, type StateTone, type Tone } from "../lib/tone";

export interface StatusDotProps {
  /** 运行中 is blue, 等你 amber, 受阻 red, 空闲 grey. */
  tone: StateTone;
  /** Pulses, for something running right now. One of the two motions that keep going; it stands still under 减少动态效果. */
  live?: boolean | undefined;
  /** Pixel size; 7 inside a chip. */
  size?: number | undefined;
  /** Accessible name. Omit when the state is printed beside the dot. */
  label?: string | undefined;
  className?: string | undefined;
}

/** A state as a small round dot. Put the word for the state beside it, or give it a label. */
export function StatusDot({ tone, live = false, size = 7, label, className }: StatusDotProps) {
  return <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-tone={tone} data-live={live ? "" : undefined}
    className={cn("tone-fill inline-block shrink-0 rounded-full", live && "live-pulse", className)} style={toneStyle(tone, { width: size, height: size })} />;
}

export interface ChipProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** The colour it speaks in: a duty's colour for identity, a state tone for state. Leader's ink by default. */
  tone?: Tone | undefined;
  /** A 16px icon before the text. */
  icon?: React.ReactNode;
  /** A pulsing dot before the text, for 运行中. */
  live?: boolean | undefined;
  /** Amber stripes for something past its date (过期, 待回看). The stripes replace the tone, so the meaning does not rest on colour. */
  overdue?: boolean | undefined;
}

// The idle grey is a colour for dots and shapes only; an idle chip keeps its grey tint and takes the muted text colour.
const idleText = { "--tone-text": "var(--text-muted)" } as React.CSSProperties;

/** A small coloured label: two to a few characters that say whose it is, what kind it is or what state it is in. */
export function Chip({ tone = "ink", icon, live = false, overdue = false, className, style, children, ...props }: ChipProps) {
  return (
    <span data-tone={overdue ? "overdue" : tone} style={toneStyle(overdue ? "waiting" : tone, tone === "idle" && !overdue ? { ...idleText, ...style } : style)}
      className={cn("inline-flex min-h-6 max-w-full shrink-0 items-center gap-[5px] whitespace-nowrap rounded-(--radius-pill) px-2 text-caption font-medium leading-(--leading-tight)", overdue ? "overdue-chip" : "tone-chip", className)} {...props}>
      {live && <StatusDot tone={tone === "waiting" || tone === "blocked" || tone === "idle" ? tone : "running"} live />}
      {icon && <span aria-hidden="true" className="inline-flex shrink-0 [&>svg]:size-4">{icon}</span>}
      <span className="truncate">{children}</span>
    </span>
  );
}

export interface IconTileProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  /** The icon, 20px in a 32 or 36 tile and 16 to 18px in a 28 one. */
  icon: React.ReactNode;
  /** The colour of the kind it stands for. */
  tone?: Tone | undefined;
  /** Pixel size: 36 in a list of to-dos, 32 in a side list, 28 in a menu. */
  size?: 28 | 32 | 36 | undefined;
  /** Accessible name. Omit when the row says what it is; the tile is then decoration. */
  label?: string | undefined;
}

/** The drawings round a tile by its size: 11px at 36, 10px at 32, 9px at 28. */
const tileRadius = { 28: "rounded-tile-sm", 32: "rounded-md", 36: "rounded-tile-lg" } as const;

/** A kind of thing as an icon on a faint tint of its colour: each kind of to-do, each kind of outcome. */
export function IconTile({ icon, tone = "blue", size = 32, label, className, style, ...props }: IconTileProps) {
  return (
    <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-tone={tone}
      className={cn("tone-tile inline-flex shrink-0 items-center justify-center", tileRadius[size], className)} style={toneStyle(tone, { width: size, height: size, ...style })} {...props}>
      {icon}
    </span>
  );
}
