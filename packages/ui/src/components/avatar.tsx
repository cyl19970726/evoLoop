import * as React from "react";
import { cn } from "../lib/cn";
import { groundStyle, toneColor, type Ground, type RoleTone } from "../lib/tone";
import { Icon, type IconName } from "./icon";

/*
 * Avatars as the design canvas draws them (docs/frontend/visual-language-design.md, 身份). An agent is its duty's colour as a solid ground
 * with one line figure on it, drawn in the colour that reads on a duty colour (--on-role: dark in the dark palette the canvas is drawn in,
 * white in the light one). The colour says which duty, the figure what kind of work the duty does, and the shape the layer: a rounded
 * square for the system layer, a circle for the business layer. A dot at the lower right says the state. The figure is one of the
 * canvas's own icons, drawn at 58% of the avatar with a 2.2 line. A person is the same circle on the text colour with one character in it.
 */

/** Where an agent stands right now, shown as a dot at the avatar's lower right. */
export type AgentPresence = "running" | "waiting" | "idle" | "stopped";
// The dot's own colours: the state colours in the dark palette, a darker step of each in the light one, so a dot is not its avatar's colour.
const presenceColors: Record<AgentPresence, string> = { running: "var(--presence-running)", waiting: "var(--presence-waiting)", idle: "var(--presence-idle)", stopped: "var(--presence-stopped)" };
const presenceNames: Record<AgentPresence, string> = { running: "运行中", waiting: "等你", idle: "空闲", stopped: "停住了" };

/** System-layer agents sit on a rounded square, business-layer agents on a circle. */
export type AvatarShape = "circle" | "square";

// The square's corner as the canvas draws it: 9px from 28px up; below that it shrinks with the avatar, so a small square does not become a circle.
const squareCorner = (size: number) => Math.min(9, (size * 9) / 28);
// How wide the state dot is, by the size of the avatar: 9px at the sizes the canvas draws a dot on (28 and 36).
const markSize = (size: number) => (size >= 44 ? 11 : size >= 24 ? 9 : 7);
// The share of the avatar its figure takes, and the line it is drawn with (on the 24 grid).
const figureShare = 0.58;
const figureLine = 2.2;
// Under 22px the canvas drops a figure's inner detail: the lines of text in a document, the tick in the magnifier.
const plainFigures: Partial<Record<IconName, IconName>> = { document: "file", "search-check": "search" };

export interface AgentAvatarProps {
  /** The figure for the kind of work the agent's duty does (the workbench reads it from the duty). A person when nothing says. */
  glyph?: IconName | undefined;
  /** The duty's colour (one colour per duty; Leader is `ink`). Without one the ground is the idle grey: a duty that is not read claims no colour. */
  tone?: RoleTone | "ink" | undefined;
  /** `square` for a system-layer agent, `circle` (the default) for a business-layer one. */
  shape?: AvatarShape | undefined;
  /** A dot at the lower right: 运行中 (blue), 等你 (amber), 空闲 (grey) or 停住了 (red). It is read out with the name, or on its own when there is no label. */
  presence?: AgentPresence | undefined;
  /** The words for the dot when 运行中, 等你 or 空闲 do not fit. */
  presenceLabel?: string | undefined;
  /** The surface the avatar sits on, so the ring around the dot matches it. The rails (`shell`) by default. */
  ground?: Ground | undefined;
  /** Pixel size: 18 in a row's margin, 24 on a timeline, 28 in rails, rows and messages, 36 on a card, 40 in a header, 56 on the profile card. */
  size?: number | undefined;
  /** Accessible name, usually the agent's name. Omit when the name is printed next to the avatar. */
  label?: string | undefined;
  className?: string | undefined;
}

/** An agent: its duty in the ground colour, the kind of work in the figure, its layer in the shape, its state in the dot at its corner. */
export function AgentAvatar({ glyph = "person", tone, shape = "circle", presence, presenceLabel, ground = "shell", size = 28, label, className }: AgentAvatarProps) {
  const state = presence ? presenceLabel ?? presenceNames[presence] : undefined;
  // The dot says something the figure does not, so it always has words: with the name when there is a label, alone otherwise.
  const name = label ? (state ? `${label}，${state}` : label) : undefined;
  const dot = markSize(size);
  return (
    <span data-avatar="agent" data-shape={shape} data-tone={tone} data-glyph={glyph}
      {...(name ? { role: "img", "aria-label": name } : state ? {} : { "aria-hidden": true })}
      className={cn("relative inline-flex shrink-0 items-center justify-center text-on-role", className)}
      style={groundStyle(ground, { width: size, height: size, borderRadius: shape === "square" ? squareCorner(size) : "50%",
        backgroundColor: tone === "ink" ? "var(--avatar-ink)" : tone ? toneColor(tone) : "var(--idle)" })}>
      <Icon name={size < 22 ? plainFigures[glyph] ?? glyph : glyph} size={Math.round(size * figureShare * 10) / 10} strokeWidth={figureLine} filled={false} />
      {presence && <span aria-hidden="true" data-presence={presence} data-mark="dot" className="ground-ring absolute box-border rounded-full"
        style={{ width: dot, height: dot, right: -2, bottom: -2, backgroundColor: presenceColors[presence] }} />}
      {state && !label && <span className="sr-only">{state}</span>}
    </span>
  );
}

/** The eight marks an agent can keep as its own (contracts: identityMarks). */
export type IdentityMarkName = "diamond" | "dot" | "layers" | "brackets" | "spark" | "grid" | "check" | "code";
// The marks as the team drawing draws them: a 16 grid, a 1.6 line, the dot filled.
const identityMarkPaths: Record<IdentityMarkName, React.ReactNode> = {
  diamond: <path d="M8 2.5 13.5 8 8 13.5 2.5 8Z" />,
  dot: <circle cx="8" cy="8" r="3" fill="currentColor" />,
  layers: <path d="M8 2.5l5.5 3-5.5 3-5.5-3zM2.5 9.2l5.5 3 5.5-3" />,
  brackets: <path d="M6 3H3.5v10H6M10 3h2.5v10H10" />,
  spark: <path d="M8 2.2l1.6 4.2 4.2 1.6-4.2 1.6L8 13.8 6.4 9.6 2.2 8l4.2-1.6z" />,
  grid: <path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z" />,
  check: <path d="M3.5 8.5l3 3 6-6.5" />,
  code: <path d="M5.5 4.5 2.5 8l3 3.5M10.5 4.5l3 3.5-3 3.5" />,
};

export interface IdentityAvatarProps {
  /** The agent's own colour and mark (its saved identity). */
  color: AgentMarkColor;
  mark: IdentityMarkName;
  presence?: AgentPresence | undefined;
  presenceLabel?: string | undefined;
  /** The surface the avatar sits on: its tint is mixed with it, so avatars that overlap in a row do not show through each other. */
  ground?: Ground | undefined;
  size?: number | undefined;
  label?: string | undefined;
  className?: string | undefined;
}

/**
 * One agent as the team drawing draws it (canvas board Team, 2026-12-11): a rounded square tinted in the agent's own colour with its own mark as a
 * line figure in that colour, so two agents of one duty are told apart at a glance; the state dot sits at the lower right as on AgentAvatar.
 */
export function IdentityAvatar({ color, mark, presence, presenceLabel, ground = "card", size = 28, label, className }: IdentityAvatarProps) {
  const state = presence ? presenceLabel ?? presenceNames[presence] : undefined;
  const name = label ? (state ? `${label}，${state}` : label) : undefined;
  const dot = markSize(size);
  const figure = Math.round(size * 0.57);
  return (
    <span data-avatar="identity" data-identity-color={color} data-identity-mark={mark}
      {...(name ? { role: "img", "aria-label": name } : state ? {} : { "aria-hidden": true })}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={groundStyle(ground, { width: size, height: size, borderRadius: Math.round(size * 0.29), color: `var(--identity-${color})`,
        backgroundColor: `color-mix(in srgb, var(--identity-${color}) 15%, var(--figure-ground))` })}>
      <svg width={figure} height={figure} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{identityMarkPaths[mark]}</svg>
      {presence && <span aria-hidden="true" data-presence={presence} data-mark="dot" className="ground-ring absolute box-border rounded-full"
        style={{ width: dot, height: dot, right: -3, bottom: -3, backgroundColor: presenceColors[presence] }} />}
      {state && !label && <span className="sr-only">{state}</span>}
    </span>
  );
}

export interface AvatarPlaceholderProps {
  /** What the empty seat is, for example 复盘，未配置. */
  label: string;
  /** The figure of the seat, for example the duty's; it is drawn muted. */
  glyph?: IconName | undefined;
  size?: number | undefined;
  className?: string | undefined;
}

/** A seat nobody holds yet: a dashed circle with the seat's figure, never a made-up agent. The canvas draws every empty seat round, the system layer's too. */
export function AvatarPlaceholder({ label, glyph, size = 28, className }: AvatarPlaceholderProps) {
  return (
    <span role="img" aria-label={label} data-avatar="seat" data-glyph={glyph}
      className={cn("seat-outline box-border inline-flex shrink-0 items-center justify-center rounded-full border-[1.5px] border-dashed text-muted-foreground", className)}
      style={{ width: size, height: size }}>
      {glyph && <Icon name={glyph} size={Math.round(size * figureShare * 10) / 10} strokeWidth={figureLine} filled={false} />}
    </span>
  );
}

/**
 * Colours of an agent's saved mark (a small badge beside its name that the person chose: colour plus icon). Like the
 * avatars these are illustration colours, not usage tokens; none is green (DEC-029).
 */
export const agentMarkColors = {
  violet: "#5b3fb5", copper: "#9d4b18", blue: "#325ea8", teal: "#2b6488",
  magenta: "#a32967", olive: "#8a6514", coral: "#a83b32", plum: "#6b4a99",
} as const;
export type AgentMarkColor = keyof typeof agentMarkColors;

export interface AgentMarkProps {
  color: AgentMarkColor;
  /** The chosen icon, about 14–18px. */
  icon: React.ReactNode;
  /** Accessible name, for example 测试的标识：紫色、菱形. */
  label: string;
  size?: number | undefined;
  className?: string | undefined;
}

/** The mark an agent keeps across clients: an icon on a tinted square in the chosen colour. */
export function AgentMark({ color, icon, label, size = 28, className }: AgentMarkProps) {
  const value = agentMarkColors[color];
  return (
    <span role="img" aria-label={label} title={label} data-mark-color={color}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full border-[1.5px] border-solid", className)}
      style={{ width: size, height: size, color: value, borderColor: value, background: `color-mix(in srgb, ${value} 10%, var(--surface-raised))` }}>
      {icon}
    </span>
  );
}

export interface PersonAvatarProps {
  name: string;
  /** The signed-in reader: drawn as 你, as on the canvas, whatever the account is called. */
  self?: boolean | undefined;
  size?: number | undefined;
  className?: string | undefined;
}

/** A person: one character on the text colour. The reader is 你; anyone else is the first character of their name. */
export function PersonAvatar({ name, self = false, size = 28, className }: PersonAvatarProps) {
  const initial = self ? "你" : Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span aria-hidden="true" data-avatar="person" className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-ink font-semibold text-on-ink", className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>
      {initial}
    </span>
  );
}
