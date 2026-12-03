import type * as React from "react";

/*
 * A tone is the one colour a graphic speaks in (docs/frontend/visual-language-design.md: colour is for identity, state and quantity).
 * The eight role tones are the duty colours; `ink` is Leader's (the text colour). The four state tones reuse the status tokens.
 * A component sets its tone as the CSS variable --tone and graphics.css derives the tint, the chip text and the glow from it.
 */
export const roleTones = ["blue", "sky", "violet", "rose", "amber", "orange", "teal", "green"] as const;
export type RoleTone = (typeof roleTones)[number];
export type StateTone = "running" | "waiting" | "blocked" | "idle";
export type Tone = RoleTone | "ink" | StateTone;

const variables: Record<Tone, string> = {
  blue: "--role-blue", sky: "--role-sky", violet: "--role-violet", rose: "--role-rose",
  amber: "--role-amber", orange: "--role-orange", teal: "--role-teal", green: "--role-green",
  ink: "--role-ink", running: "--running", waiting: "--warning", blocked: "--danger", idle: "--idle",
};

/** The token a tone reads, as a CSS value: `var(--role-blue)`. */
export function toneColor(tone: Tone): string {
  return `var(${variables[tone]})`;
}

/** Inline style that sets --tone, merged with any style the caller passes. */
export function toneStyle(tone: Tone, style?: React.CSSProperties): React.CSSProperties {
  return { "--tone": toneColor(tone), ...style } as React.CSSProperties;
}

/** The surface a graphic sits on, so the parts that cut into it (a status dot's ring, a hollow step) take its colour. */
export type Ground = "shell" | "panel" | "card";
const grounds: Record<Ground, string> = { shell: "var(--surface-sunken)", panel: "var(--background)", card: "var(--surface-raised)" };

/** Inline style that sets --figure-ground. */
export function groundStyle(ground: Ground, style?: React.CSSProperties): React.CSSProperties {
  return { "--figure-ground": grounds[ground], ...style } as React.CSSProperties;
}

/** The role tone at a position in a list of duties: a page that lists duties hands colours out in order, so two duties share one only after eight. */
export function roleToneAt(index: number): RoleTone {
  return roleTones[((index % roleTones.length) + roleTones.length) % roleTones.length] as RoleTone;
}

/** A stable role tone from a duty's id, for a place that has one duty and no list to count in. */
export function roleToneFor(seed: string): RoleTone {
  let h = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    h ^= seed.charCodeAt(index);
    h = Math.imul(h, 0x01000193);
  }
  return roleToneAt(h >>> 0);
}
