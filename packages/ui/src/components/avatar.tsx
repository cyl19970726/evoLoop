import * as React from "react";
import { cn } from "../lib/cn";
import { groundStyle, type Ground, type RoleTone } from "../lib/tone";

/*
 * Agent avatars are illustrations, so their colours live here rather than in tokens.css.
 * The background colour follows the role (all instances of one role share it); hair and accessories follow the
 * individual agent. The illustration's own pastel grounds use no green (DEC-029). An avatar given a `tone` stands on its
 * duty's colour instead (DEC-058, the eight role colours and Leader's ink, which do include teal and green).
 */

type HairStyle = "short" | "bun" | "curly" | "long" | "bob" | "side";

export interface AvatarLook {
  background: string;
  shirt: string;
  skin: string;
  shade: string;
  hair: HairStyle;
  hairColor: string;
  glasses?: boolean | undefined;
  hat?: string | undefined;
  tie?: boolean | undefined;
}

const rolePalettes = [
  { background: "#dce3fa", shirt: "#4c66d1" },
  { background: "#f4e2d1", shirt: "#33415c" },
  { background: "#ebe0f6", shirt: "#8b5a9c" },
  { background: "#fbe4dc", shirt: "#d2704f" },
  { background: "#fcefc9", shirt: "#c9962f" },
  { background: "#e6e1d8", shirt: "#3b3834" },
  { background: "#e0e8f2", shirt: "#56708f" },
] as const;
const skins = [["#f5d3b8", "#e8bc9c"], ["#ebc09b", "#d9a781"], ["#d9a27c", "#c48b66"], ["#f0c9a8", "#ddb08c"]] as const;
const hairStyles: HairStyle[] = ["short", "bun", "curly", "long", "bob", "side"];
const hairColors = ["#2e241e", "#1f1a17", "#4a3021", "#3b2a20", "#8e877c", "#5a3a28"] as const;

/** Fixed looks for the system agents, so 统筹 and 复盘 are recognisable in every project. */
export const systemLooks = {
  leader: { background: "#e6e1d8", shirt: "#3b3834", skin: "#f0c9a8", shade: "#ddb08c", hair: "side", hairColor: "#2b2724", tie: true },
  review: { background: "#e0e8f2", shirt: "#56708f", skin: "#f5d3b8", shade: "#e8bc9c", hair: "bob", hairColor: "#8e877c", glasses: true },
} satisfies Record<string, AvatarLook>;

function pick<T>(list: readonly T[], n: number): T {
  return list[n % list.length] as T;
}

function hash(value: string) {
  let h = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    h ^= value.charCodeAt(index);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Derives a stable look: the role picks the background, the agent picks everything else. */
export function avatarLook(agentSeed: string, roleSeed: string = agentSeed): AvatarLook {
  const palette = pick(rolePalettes, hash(roleSeed));
  const h = hash(agentSeed);
  const [skin, shade] = pick(skins, h);
  const extra = (h >>> 12) % 7;
  return {
    ...palette,
    skin,
    shade,
    hair: pick(hairStyles, h >>> 4),
    hairColor: pick(hairColors, h >>> 8),
    glasses: extra === 0 || extra === 3,
    tie: extra === 6,
    ...(extra === 5 ? { hat: "#c2643c" } : {}),
  };
}

/** Lists every role background, for tests and the sample page. */
export const avatarRoleBackgrounds: readonly string[] = rolePalettes.map(palette => palette.background);

/**
 * The ground of an avatar that takes its duty's colour: the role colours of the dark palette. They stay this bright in the
 * light theme too, because the figure is drawn for a bright ground and the light theme's role tokens are dark enough to be
 * text. graphics.test.ts holds these equal to the dark --role-* values in tokens.css.
 */
export const avatarRoleGrounds: Record<RoleTone, string> = {
  blue: "#5aa2ff", sky: "#45c1f0", violet: "#a18bff", rose: "#ff7aa0", amber: "#f0b354", orange: "#ff9360", teal: "#3fd4c2", green: "#6fd27a",
};

/**
 * Leader's ground is a token, not one of the literals above: the near-white of the dark palette would leave the square unseen on
 * the light shell, so --avatar-ink has a value for each palette. The shirt is a darker shade of whichever it is.
 */
const inkGround = { background: "var(--avatar-ink)", shirt: "color-mix(in srgb, var(--avatar-ink) 50%, #0b0e14)" };

/** A darker shade of a ground for the shirt, so the figure stays one colour family with its duty. */
function shade(hex: string): string {
  const deep = [0x0b, 0x0e, 0x14];
  return `#${[1, 3, 5].map((offset, index) => Math.round(Number.parseInt(hex.slice(offset, offset + 2), 16) * 0.5 + (deep[index] as number) * 0.5).toString(16).padStart(2, "0")).join("")}`;
}

/** Where an agent stands right now, shown as a mark at the avatar's lower right. */
export type AgentPresence = "running" | "waiting" | "idle";
const presenceColors: Record<AgentPresence, string> = { running: "var(--running)", waiting: "var(--warning)", idle: "var(--idle)" };
const presenceNames: Record<AgentPresence, string> = { running: "运行中", waiting: "等你", idle: "空闲" };
/**
 * The three states differ in shape as well as colour, so they can be told apart without the colour (in the light palette the three
 * are almost the same lightness): a filled dot is running, a diamond waits for the person, a hollow ring is idle.
 */
type PresenceShape = "dot" | "diamond" | "ring";
const presenceShapes: Record<AgentPresence, PresenceShape> = { running: "dot", waiting: "diamond", idle: "ring" };

/** System-layer agents sit on a rounded square, business-layer agents on a circle. */
export type AvatarShape = "circle" | "square";

// The square's corner on the 40 grid: 9px at the 28px the canvas draws it.
const squareCorner = 12.9;
// How wide the state mark is, by the size of the avatar; the smallest avatars (under 24px) get the smallest.
const smallestMark = 7;
const markSize = (size: number) => (size >= 44 ? 11 : size >= 24 ? 9 : smallestMark);

function Hair({ style, color }: { style: HairStyle; color: string }) {
  const fringe = "M11.6 17.4c.6-4.9 4-7.7 8.4-7.7 4.6 0 7.8 2.8 8.4 7.7-2.4-2.3-5.2-3.7-8.6-3.7-3.2 0-6 1.2-8.2 3.7z";
  switch (style) {
    case "short": return <path d="M11.2 18.4c-.5-5.8 3.4-9.6 8.8-9.6s9.3 3.8 8.8 9.6c-1.4-2.7-3.7-4.3-6.5-4.7-1.3 1.5-3.7 2.5-6.3 2.5-1.9 0-3.6.6-4.8 2.2z" fill={color} />;
    case "bun": return <><circle cx="20" cy="8.4" r="3.5" fill={color} /><path d="M11.4 18.2c-.2-5.3 3.6-9 8.6-9s8.8 3.7 8.6 9c-2-2.7-5-4.1-8.6-4.1s-6.6 1.4-8.6 4.1z" fill={color} /></>;
    case "curly": return <>{[[13.4, 13.2, 3.3], [16.9, 10.7, 3.5], [21, 10.1, 3.5], [24.8, 11.6, 3.3], [27.3, 15.1, 2.7], [12.2, 16.5, 2.5]].map(([cx, cy, r]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} fill={color} />)}</>;
    case "long":
    case "bob": return <path d={fringe} fill={color} />;
    case "side": return <path d="M11.4 18.6c-.6-5.9 3.2-9.8 8.6-9.8 5.6 0 9.3 3.9 8.6 9.8-.8-3.3-2.6-5.5-5-6.3-2.7 1.7-7.3 2.5-12.2 6.3z" fill={color} />;
  }
}

function BackHair({ style, color }: { style: HairStyle; color: string }) {
  if (style === "long") return <path d="M10.6 19.5c0-6.5 4-10.9 9.4-10.9s9.4 4.4 9.4 10.9v8.6c-1.6.9-3.4.9-4.6 0v-7.1H15.2v7.1c-1.2.9-3 .9-4.6 0z" fill={color} />;
  if (style === "bob") return <path d="M10.8 20c0-6.3 4-10.7 9.2-10.7s9.2 4.4 9.2 10.7v3.4c-1.2.8-2.6.8-3.4 0v-3.2H14.2v3.2c-.8.8-2.2.8-3.4 0z" fill={color} />;
  return null;
}

export interface AgentAvatarProps {
  /** Stable id of the agent (Session); decides hair and accessories. */
  seed: string;
  /** Stable id of its role; decides the background colour. Defaults to the seed. */
  roleSeed?: string | undefined;
  /** Overrides the derived look, for example systemLooks.leader. */
  look?: AvatarLook | undefined;
  /** The duty's colour (one colour per duty; Leader is `ink`). The avatar stands on it instead of the illustration's own pastel. */
  tone?: RoleTone | "ink" | undefined;
  /** `square` for a system-layer agent, `circle` (the default) for a business-layer one. */
  shape?: AvatarShape | undefined;
  /** A mark at the lower right: 运行中 (a blue dot), 等你 (an amber diamond) or 空闲 (a grey ring). It is read out with the name, or on its own when there is no label. */
  presence?: AgentPresence | undefined;
  /** The words for the mark when 运行中, 等你 or 空闲 do not fit. */
  presenceLabel?: string | undefined;
  /** The surface the avatar sits on, so the ring around the mark matches it. The rails (`shell`) by default. */
  ground?: Ground | undefined;
  /** Pixel size: 16–24 in flows and tables, 30 in rails, 32–40 in headers. */
  size?: number | undefined;
  /** Accessible name, usually the agent's name. Omit when the name is printed next to the avatar. */
  label?: string | undefined;
  className?: string | undefined;
}

/** A cartoon avatar for an agent: its duty in the ground colour, its layer in the shape, its state in the mark at its corner. */
export function AgentAvatar({ seed, roleSeed, look, tone, shape = "circle", presence, presenceLabel, ground = "shell", size = 30, label, className }: AgentAvatarProps) {
  const clipId = React.useId();
  const derived = look ?? avatarLook(seed, roleSeed);
  const a = tone === "ink" ? { ...derived, ...inkGround } : tone ? { ...derived, background: avatarRoleGrounds[tone], shirt: shade(avatarRoleGrounds[tone]) } : derived;
  // The same shape clips the figure and paints its ground; the circle is drawn exactly as before the square existed.
  const outline = (fill?: string) => shape === "square" ? <rect width="40" height="40" rx={squareCorner} fill={fill} /> : <circle cx="20" cy="20" r="20" fill={fill} />;
  const state = presence ? presenceLabel ?? presenceNames[presence] : undefined;
  const figure = (
    <svg width={size} height={size} viewBox="0 0 40 40" data-shape={shape} data-tone={tone}
      {...(presence ? { "aria-hidden": true } : { role: label ? "img" : undefined, "aria-label": label, "aria-hidden": label ? undefined : true })}
      className={cn("block shrink-0", !presence && className)}>
      <defs><clipPath id={clipId}>{outline()}</clipPath></defs>
      <g clipPath={`url(#${clipId})`}>
        {outline(a.background)}
        <BackHair style={a.hair} color={a.hairColor} />
        <path d="M6.5 41c1.2-7.4 6.8-11.4 13.5-11.4s12.3 4 13.5 11.4z" fill={a.shirt} />
        <rect x="17.4" y="24.8" width="5.2" height="5.4" rx="1.8" fill={a.shade} />
        <circle cx="11.6" cy="19.8" r="1.6" fill={a.skin} />
        <circle cx="28.4" cy="19.8" r="1.6" fill={a.skin} />
        <circle cx="20" cy="19" r="8.6" fill={a.skin} />
        <Hair style={a.hair} color={a.hairColor} />
        {a.tie && <path d="M17.4 30.2l2.6 2.4 2.6-2.4M20 32.4l-1.2 5.6L20 39.6l1.2-1.6z" fill="#c2643c" stroke="#f4efe7" strokeWidth="0.6" />}
        {a.hat && <ellipse cx="19" cy="10.6" rx="9.6" ry="3.4" fill={a.hat} transform="rotate(-8 19 10.6)" />}
        <circle cx="16.9" cy="19.7" r="1.05" fill="#2b2420" />
        <circle cx="23.1" cy="19.7" r="1.05" fill="#2b2420" />
        <circle cx="14.7" cy="22.3" r="1.4" fill="#f09a80" opacity="0.35" />
        <circle cx="25.3" cy="22.3" r="1.4" fill="#f09a80" opacity="0.35" />
        <path d="M17.3 23.2c1.6 1.4 3.8 1.4 5.4 0" fill="none" stroke="#2b2420" strokeWidth="1.1" strokeLinecap="round" />
        {a.glasses && <g fill="none" stroke="#2b2420" strokeWidth="0.9"><circle cx="16.9" cy="19.7" r="2.7" /><circle cx="23.1" cy="19.7" r="2.7" /><path d="M19.6 19.6h0.8" /></g>}
      </g>
    </svg>
  );
  if (!presence) return figure;
  const dot = markSize(size);
  const mark = presenceShapes[presence];
  // A diamond is a square turned on its corner: drawn a little smaller, so corner to corner it is about as wide as the dot.
  // On the smallest avatars (under 24px) that leaves too few pixels to tell it from the dot, so there its corners stay sharp.
  const small = dot === smallestMark;
  const side = mark === "diamond" ? Math.round(dot * 0.8) : dot;
  const inset = -2 + (dot - side) / 2;
  // The mark says something the picture does not, so it always has words: with the name when there is a label, alone otherwise.
  return (
    <span className={cn("relative inline-flex shrink-0", className)} style={groundStyle(ground, { width: size, height: size })}
      {...(label ? { role: "img", "aria-label": `${label}，${state}` } : {})}>
      {figure}
      <span aria-hidden="true" data-presence={presence} data-mark={mark}
        className={cn("ground-ring absolute box-border", mark === "diamond" ? cn("rotate-45", !small && "rounded-(--radius-unit)") : "rounded-full", mark === "ring" && "ground-fill border-2")}
        style={{ width: side, height: side, right: inset, bottom: inset, ...(mark === "ring" ? { borderColor: presenceColors[presence] } : { backgroundColor: presenceColors[presence] }) }} />
      {!label && <span className="sr-only">{state}</span>}
    </span>
  );
}

export interface AvatarPlaceholderProps {
  /** What the empty seat is, for example 复盘，未配置. */
  label: string;
  /** A glyph for the seat, for example the duty's icon; it is drawn muted. */
  icon?: React.ReactNode;
  /** `square` for a system-layer seat, `circle` (the default) for a business-layer one. */
  shape?: AvatarShape | undefined;
  size?: number | undefined;
  className?: string | undefined;
}

/** A seat nobody holds yet: a dashed outline in the avatar's shape, never a made-up face. */
export function AvatarPlaceholder({ label, icon, shape = "circle", size = 30, className }: AvatarPlaceholderProps) {
  return (
    <span role="img" aria-label={label} data-shape={shape} className={cn("relative inline-flex shrink-0 items-center justify-center text-muted-foreground", className)} style={{ width: size, height: size }}>
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 40 40" className="absolute inset-0" fill="none" stroke="var(--figure-rest)" strokeWidth={1.5} strokeDasharray="4 3">
        {shape === "square"
          ? <rect x="1" y="1" width="38" height="38" rx={squareCorner - 1} vectorEffect="non-scaling-stroke" />
          : <circle cx="20" cy="20" r="19" vectorEffect="non-scaling-stroke" />}
      </svg>
      {icon && <span aria-hidden="true" className="relative inline-flex size-3/5 items-center justify-center [&>svg]:size-full">{icon}</span>}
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
  size?: number | undefined;
  className?: string | undefined;
}

/** A person's account: the first character on the brand colour. */
export function PersonAvatar({ name, size = 30, className }: PersonAvatarProps) {
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-brand font-semibold text-on-brand", className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}>
      {initial}
    </span>
  );
}
