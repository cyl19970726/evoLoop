import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Two palettes. The dark one is the default look, "深色仪表" (DEC-058, docs/frontend/visual-language-design.md): a blue-black ground with colour kept for identity,
// state and quantity. The light one is still the design language of 2026-11-22 (process Document 71eed733, revision 38872c80, section two: neutral grey with ink
// green) until it is redrawn. tokens.css must hold these values exactly, and every text colour must reach 4.5:1 on every surface it is drawn on (WCAG AA, small
// text). Both checks read tokens.css itself, so a changed token fails here in CI.
const tokensPath = join(dirname(fileURLToPath(import.meta.url)), "../src/tokens.css");
const css = readFileSync(tokensPath, "utf8");
const darkAt = css.indexOf(':root[data-theme="dark"]');
const blocks = { light: css.slice(0, darkAt), dark: css.slice(darkAt) };

function valueOf(mode: "light" | "dark", name: string): string {
  const match = blocks[mode].match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,6})\\b`));
  assert.ok(match, `--${name} has no hex value in the ${mode} block`);
  const hex = match[1]!.toLowerCase();
  return hex.length === 4 ? `#${[...hex.slice(1)].map(c => c + c).join("")}` : hex;
}

const specification: Array<[string, string, string]> = [
  ["surface-sunken", "#f4f4f3", "#0b0e14"],
  ["background", "#ffffff", "#10141c"],
  ["surface-raised", "#ffffff", "#171c27"],
  ["surface-muted", "#f7f7f6", "#141923"],
  ["surface-field", "#f2f2f1", "#171c27"],
  ["surface-selected", "#ececea", "#1f2633"],
  ["selected-on-shell", "#e4e4e2", "#1c2230"],
  // The inverted tile of the selected space on the outer rail (the drawings' --ink / --on-ink): the text colour as a ground, the shell colour on it.
  ["ink", "#171717", "#eceff4"],
  ["on-ink", "#f4f4f3", "#0b0e14"],
  ["border", "#e6e6e4", "#222938"],
  ["border-strong", "#bdbdb9", "#333d50"],
  ["text", "#171717", "#eceff4"],
  ["text-secondary", "#525252", "#b5bcc8"],
  ["text-muted", "#666666", "#8b93a2"],
  ["accent", "#0b6b52", "#5aa2ff"],
  ["accent-strong", "#095843", "#8cc0ff"],
  ["accent-soft", "#ececea", "#1f2633"],
  ["on-accent", "#ffffff", "#0b0e14"],
  ["running", "#2456c8", "#5aa2ff"],
  ["warning", "#775000", "#f0b354"],
  ["warning-soft", "#fceed1", "#2e2716"],
  ["danger", "#a3203a", "#ff6b7d"],
  ["danger-soft", "#fde9e9", "#331a20"],
  ["done", "#525252", "#a3abb8"],
  ["done-soft", "#f2f2f1", "#1c2230"],
  ["brand", "#0f6b53", "#5aa2ff"],
  ["on-brand", "#ffffff", "#0b0e14"],
  ["brand-hover", "#0c5c47", "#74b1ff"],
  ["brand-pressed", "#0a4d3c", "#8cc0ff"],
  ["brand-soft", "#ffffff", "#171c27"],
  ["on-brand-soft", "#171717", "#eceff4"],
  ["brand-soft-hover", "#f2f2f1", "#1f2633"],
  ["brand-soft-pressed", "#ececea", "#283142"],
  // The mark is the same in both themes (DEC-087): its square runs from logo-top down to logo.
  ["logo-top", "#6fb0ff", "#6fb0ff"],
  ["logo", "#2458d6", "#2458d6"],
  ["on-logo", "#ffffff", "#ffffff"],
  ["logo-eye", "#0d1b36", "#0d1b36"],
  ["user-bubble", "#ececea", "#232a37"],
  ["on-user-bubble", "#171717", "#ebe9e6"],
  ["count-bg", "#171717", "#ff6b7d"],
  ["count-fg", "#ffffff", "#0b0e14"],
  // Duties (DEC-058). The dark values are the confirmed drawings' (docs/frontend/visual-language-design.md, 取值); the light ones keep each hue and are dark enough for text.
  ["role-blue", "#2456c8", "#5aa2ff"],
  ["role-sky", "#0b6c99", "#45c1f0"],
  ["role-violet", "#6246d4", "#a18bff"],
  ["role-rose", "#c2255c", "#ff7aa0"],
  ["role-amber", "#8a5a00", "#f0b354"],
  ["role-orange", "#b84a12", "#ff9360"],
  ["role-teal", "#0c7568", "#3fd4c2"],
  ["role-green", "#2c7a35", "#6fd27a"],
  ["on-role", "#ffffff", "#0b0e14"],
  ["idle", "#6b7280", "#6f7888"],
  // The unlit but meaningful part of a figure, and the ground of Leader's avatar: both must show on every surface (checked below).
  ["figure-rest", "#868c96", "#606b82"],
  ["avatar-ink", "#7a8393", "#eceff4"],
  ["tone-lean", "#000000", "#ffffff"],
];

test("tokens.css holds the specified light and dark value of every colour token", () => {
  const diff: string[] = [];
  for (const [name, light, dark] of specification) {
    for (const [mode, want] of [["light", light], ["dark", dark]] as const) {
      const got = valueOf(mode, name);
      console.log(`${got === want ? "ok  " : "DIFF"} ${mode.padEnd(5)} --${name.padEnd(17)} ${got} ${got === want ? "=" : "!="} ${want}`);
      if (got !== want) diff.push(`${mode} --${name}: ${got}, specified ${want}`);
    }
  }
  assert.deepEqual(diff, []);
});

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// Every text colour with every surface it is drawn on. Neutral text and role colours go on all surfaces, the selected fills included.
const surfaces = ["surface-sunken", "background", "surface-raised", "surface-muted", "surface-field", "surface-selected", "selected-on-shell"];
const pairs: Array<[string, string]> = [];
for (const text of ["text", "text-secondary", "text-muted"]) for (const surface of surfaces) pairs.push([text, surface]);
for (const role of ["accent", "accent-strong", "running", "warning", "danger", "done"]) for (const surface of surfaces) pairs.push([role, surface]);
pairs.push(["warning", "warning-soft"], ["danger", "danger-soft"], ["done", "done-soft"], ["text", "warning-soft"], ["text", "danger-soft"], ["text-secondary", "warning-soft"], ["text-secondary", "danger-soft"],
  ["on-accent", "accent"], ["on-brand", "brand"], ["on-brand", "brand-hover"], ["on-brand", "brand-pressed"], ["on-user-bubble", "user-bubble"], ["count-fg", "count-bg"], ["on-logo", "logo"], ["logo-eye", "on-logo"], ["on-ink", "ink"],
  ["on-brand-soft", "brand-soft"], ["on-brand-soft", "brand-soft-hover"], ["on-brand-soft", "brand-soft-pressed"],
  ["text", "accent-soft"], ["text-secondary", "accent-soft"], ["text-muted", "accent-soft"], ["accent", "accent-soft"]);

test("every text colour reaches 4.5:1 on its background, in both modes", () => {
  const low: string[] = [];
  let lowest = { ratio: Infinity, label: "" };
  for (const mode of ["light", "dark"] as const) {
    for (const [text, surface] of pairs) {
      const ratio = contrast(valueOf(mode, text), valueOf(mode, surface));
      if (ratio < lowest.ratio) lowest = { ratio, label: `${mode} --${text} on --${surface}` };
      if (ratio < 4.5) low.push(`${mode} --${text} on --${surface}: ${ratio.toFixed(2)}`);
    }
  }
  console.log(`checked ${pairs.length * 2} combinations; lowest ${lowest.ratio.toFixed(2)} (${lowest.label})`);
  assert.deepEqual(low, []);
});

// The visor of the mark is a shape, not text, and lies on a shade that runs from --logo-top down to --logo, of which the pair above is only the bottom edge:
// here it is measured where it really lies. 3 is what WCAG asks of a shape. 2.95 is in no standard: it was measured from the drawing for 24px and below,
// made after the person chose the mark on 2026-12-29, and a later change of colour may only make the mark clearer.
test("the mark's white visor stands out from the shade it lies on, along its whole height, at both of its sizes", () => {
  const [top, deep, visor] = ["logo-top", "logo", "on-logo"].map(name => valueOf("light", name)) as [string, string, string];
  const shade = (y: number) => `#${[1, 3, 5].map(at => { const [from, to] = [top, deep].map(hex => parseInt(hex.slice(at, at + 2), 16)) as [number, number]; return Math.round(from + (to - from) * y / 64).toString(16).padStart(2, "0"); }).join("")}`;
  const lowest = (from: number, to: number) => Math.min(...Array.from({ length: 101 }, (_, step) => contrast(visor, shade(from + (to - from) * step / 100))));
  const [large, small] = [lowest(20.5, 43.5), lowest(32 - 11.5 * 1.14, 32 + 11.5 * 1.14)];
  console.log(`visor on its shade: ${large.toFixed(2)} above 24px, ${small.toFixed(2)} at 24px and below`);
  assert.ok(large >= 3, `above 24px: ${large.toFixed(2)}`);
  assert.ok(small >= 2.95, `at 24px and below: ${small.toFixed(2)}`);
});

/** Hue in degrees and the spread between the strongest and weakest channel (0 to 1); a spread under 0.04 counts as no hue. */
function tint(hex: string): { hue: number | null; spread: number } {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.04) return { hue: null, spread: d };
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { hue: (h * 60 + 360) % 360, spread: d };
}
const hue = (hex: string) => tint(hex).hue;

test("light: green is for links, focus and the primary button only; running, done, warning and danger are not green, and done is a neutral grey", () => {
  for (const name of ["running", "warning", "danger", "logo"]) {
    const h = hue(valueOf("light", name));
    assert.ok(h === null || h < 90 || h > 160, `light --${name} is green-ish (hue ${h?.toFixed(0)})`);
  }
  assert.equal(hue(valueOf("light", "done")), null, "light --done is a neutral grey");
  assert.notEqual(valueOf("light", "running"), valueOf("light", "accent"), "light running blue is not the link green");
  for (const name of ["surface-sunken", "background", "surface-raised", "surface-selected", "border", "text"]) assert.equal(hue(valueOf("light", name)), null, `light --${name} is a neutral grey`);
});

test("dark: a blue-black ground; one blue for links, the primary button and in progress; amber waits, red is blocked; done is a quiet grey", () => {
  // The ground: every surface and line is either without hue or a faint blue, never another tint, and the tint stays faint.
  for (const name of ["surface-sunken", "background", "surface-raised", "surface-muted", "surface-selected", "selected-on-shell", "border", "border-strong"]) {
    const { hue: h, spread } = tint(valueOf("dark", name));
    assert.ok(h === null || (h >= 205 && h <= 235), `dark --${name} is blue-black (hue ${h?.toFixed(0)})`);
    assert.ok(spread <= 0.14, `dark --${name} is only faintly tinted (spread ${spread.toFixed(2)})`);
  }
  assert.ok(tint(valueOf("dark", "text")).spread < 0.05, "dark --text is close to white without a colour of its own");
  // One blue does three jobs, so the colour means "this is live or actionable" wherever it appears.
  const blue = hue(valueOf("dark", "accent"));
  assert.ok(blue !== null && blue >= 200 && blue <= 230, `dark --accent is blue (hue ${blue?.toFixed(0)})`);
  assert.equal(valueOf("dark", "running"), valueOf("dark", "accent"), "in progress is the same blue as links");
  assert.equal(valueOf("dark", "brand"), valueOf("dark", "accent"), "the primary button is the same blue");
  const amber = hue(valueOf("dark", "warning")), red = hue(valueOf("dark", "danger"));
  assert.ok(amber !== null && amber >= 25 && amber <= 50, `dark --warning is amber (hue ${amber?.toFixed(0)})`);
  assert.ok(red !== null && (red >= 340 || red <= 15), `dark --danger is red (hue ${red?.toFixed(0)})`);
  assert.ok(tint(valueOf("dark", "done")).spread < 0.1, "dark --done is a quiet grey, not a state colour");
  for (const name of ["accent", "running", "warning", "danger", "logo"]) {
    const h = hue(valueOf("dark", name));
    assert.ok(h === null || h < 90 || h > 160, `dark --${name} is green-ish (hue ${h?.toFixed(0)})`);
  }
});

test("the shapes: containers 14 and 16, controls 10, tags 7, no shadow but on floating layers, no edge bar and no pill in the components", () => {
  const read = (path: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), path), "utf8");
  const radii = Object.fromEntries(["inline", "control", "card", "panel", "pill"].map(name => [name, css.match(new RegExp(`--radius-${name}:\\s*(\\d+)px`))?.[1]]));
  assert.deepEqual(radii, { inline: "6", control: "10", card: "14", panel: "16", pill: "7" });
  assert.match(css, /--shadow-panel: 0 0 #0000/); assert.match(css, /--shadow-control: 0 0 #0000/);
  const theme = read("../src/theme.css");
  assert.doesNotMatch(theme, /inset 3px/, "the selected place has no edge bar"); assert.doesNotMatch(theme, /selected-edge/);
  const button = read("../src/components/button.tsx");
  assert.doesNotMatch(button, /rounded-full/, "buttons are not pills"); assert.doesNotMatch(button, /color-mix/, "a selected tab has no accent outline");
  assert.match(button, /bg-brand text-on-brand/); assert.match(button, /secondary: "bg-brand-soft text-on-brand-soft shadow-button /);
  // shadow-button is the 1px strong line plus the dark-only top light (tokens.css --elevation-button).
  assert.match(css, /--elevation-button: inset 0 0 0 1px var\(--border-strong\), var\(--highlight-button\);/);
  assert.doesNotMatch(read("../src/components/status.tsx"), /rounded-full px-2\.5/, "a status is not a capsule");
  assert.match(theme, /@utility selected-mark[\s\S]*font-weight: 600/, "a selected row is a neutral fill with heavier text");
});

test("hover and pressed are solid fills, not opacity, on the primary and secondary button", () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/components/button.tsx"), "utf8");
  const line = (variant: string) => source.split("\n").find(l => l.trim().startsWith(`${variant}:`)) ?? "";
  for (const variant of ["primary", "secondary"]) {
    assert.match(line(variant), /hover:bg-/, `${variant} has a solid hover fill`);
    assert.match(line(variant), /active:bg-/, `${variant} has a solid pressed fill`);
    assert.doesNotMatch(line(variant), /opacity/, `${variant} does not use opacity for hover or pressed`);
  }
});

test("the count dot is not the brand colour; in light it is ink, apart from the failure colour; in dark it is the red the person must look at", () => {
  for (const mode of ["light", "dark"] as const) {
    assert.notEqual(valueOf(mode, "count-bg"), valueOf(mode, "brand"));
    assert.notEqual(valueOf(mode, "done"), valueOf(mode, "danger"));
  }
  assert.notEqual(valueOf("light", "count-bg"), valueOf("light", "danger"));
  const count = hue(valueOf("dark", "count-bg"));
  assert.ok(count !== null && (count >= 340 || count <= 15), `dark --count-bg is red (hue ${count?.toFixed(0)})`);
});

// The graphic components (docs/frontend/components.md, 图形组件) speak in one colour each, a "tone": a duty's colour, Leader's ink or a state colour.
// graphics.css turns a tone into an icon tile (the tone on an 18% tint of itself), a chip (text leaned towards --tone-lean on a 16% tint) and plain fills.
const roles = ["role-blue", "role-sky", "role-violet", "role-rose", "role-amber", "role-orange", "role-teal", "role-green"];
const graphics = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/graphics.css"), "utf8");
const toneOf = (mode: "light" | "dark", name: string) => valueOf(mode, name === "role-ink" ? "text" : name);
/** color-mix(in srgb, a share, b): the channels are mixed as written, without linearising. */
function mix(a: string, share: number, b: string): string {
  return `#${[1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
}
/** The percentages a utility in graphics.css mixes with, in the order written. */
function shares(utility: string): number[] {
  const block = graphics.match(new RegExp(`@utility ${utility} \\{([\\s\\S]*?)\\n\\}`))?.[1] ?? graphics.match(new RegExp(`@utility ${utility} \\{([^}]*)\\}`))?.[1];
  assert.ok(block, `graphics.css defines ${utility}`);
  return [...block.matchAll(/(\d+)%/g)].map(match => Number(match[1]) / 100);
}

test("Leader's colour is the text colour, and the eight duty colours keep their hue between light and dark", () => {
  assert.match(blocks.light, /--role-ink:\s*var\(--text\)/, "--role-ink follows --text in both palettes");
  assert.doesNotMatch(blocks.dark, /--role-ink:/, "set once, so it cannot drift from --text");
  const hues = roles.map(name => hue(valueOf("dark", name)) as number);
  for (const [index, name] of roles.entries()) {
    const light = hue(valueOf("light", name)), dark = hues[index] as number;
    assert.ok(light !== null && Math.min(Math.abs(light - dark), 360 - Math.abs(light - dark)) <= 25, `${name}: light hue ${light?.toFixed(0)} follows dark hue ${dark.toFixed(0)}`);
    for (const [other, otherHue] of hues.entries()) if (other !== index) {
      const apart = Math.min(Math.abs(otherHue - dark), 360 - Math.abs(otherHue - dark));
      assert.ok(apart >= 15, `${name} and ${roles[other]} are ${apart.toFixed(0)}° apart: two duties must not look alike`);
    }
  }
  assert.equal(valueOf("dark", "role-blue"), valueOf("dark", "running"), "dark: the first duty colour is the blue of in progress, as drawn");
  assert.equal(valueOf("dark", "role-amber"), valueOf("dark", "warning"), "dark: the amber duty colour is the amber of waiting, as drawn");
});

test("tones read on what they are drawn on: a glyph on a duty colour, a chip, an icon tile, a fill on every surface, in both modes", () => {
  const [tile] = shares("tone-tile"), [chipTint, chipText] = shares("tone-chip");
  assert.deepEqual([tile, chipTint, chipText], [0.18, 0.16, 0.82], "the tint and lean of the drawings");
  const low: string[] = [];
  const check = (label: string, ratio: number, floor: number) => { if (ratio < floor) low.push(`${label}: ${ratio.toFixed(2)} < ${floor}`); };
  for (const mode of ["light", "dark"] as const) {
    const ground = valueOf(mode, "background"), lean = valueOf(mode, "tone-lean");
    for (const name of [...roles, "role-ink"]) check(`${mode} --on-role on --${name}`, contrast(valueOf(mode, "on-role"), toneOf(mode, name)), 4.5);
    for (const name of [...roles, "role-ink", "running", "warning", "danger", "idle"]) {
      const tone = toneOf(mode, name);
      // An idle chip's text is the muted text colour: the idle grey itself is for dots and shapes, never for text.
      const text = name === "idle" ? valueOf(mode, "text-muted") : mix(tone, chipText!, lean);
      check(`${mode} chip text on its tint, --${name}`, contrast(text, mix(tone, chipTint!, ground)), 4.5);
      // An icon and a fill are graphics, not text: 3:1 (WCAG 1.4.11).
      check(`${mode} icon on its tile, --${name}`, contrast(tone, mix(tone, tile!, ground)), 3);
      for (const surface of ["surface-sunken", "background", "surface-raised"]) check(`${mode} --${name} fill on --${surface}`, contrast(tone, valueOf(mode, surface)), 3);
    }
    // What is not lit still says something (the other days' columns, the squares not reached, the dashed outline of no reading), and
    // Leader's square avatar has to be seen as a square: both are graphics, 3:1 on the shell, the panel and a card.
    for (const name of ["figure-rest", "avatar-ink"]) for (const surface of ["surface-sunken", "background", "surface-raised"]) check(`${mode} --${name} on --${surface}`, contrast(valueOf(mode, name), valueOf(mode, surface)), 3);
    // Lit against unlit. A lit part (today's column, a lit square) is told from the unlit ones by its colour, its glow and its place.
    // The colour alone cannot reach 3:1 both ways: the unlit grey has to be 3:1 from the surface to be seen at all, and the lit tones
    // are themselves only about 6:1 from it, so what is left between the two is about 2:1 (less in the light palette, where both are
    // darker than the ground). This holds the floor that is there, so a later change of either colour cannot quietly close the gap.
    // The idle grey is left out: it is nearly the unlit grey, which is why DayBars and UnitGrid do not take it as a tone (LitTone).
    for (const name of [...roles, "role-ink", "running", "warning", "danger"]) check(`${mode} lit --${name} against the unlit --figure-rest`, contrast(toneOf(mode, name), valueOf(mode, "figure-rest")), 1.5);
    // 过期: amber stripes. The chip's text must read on both bands; the bar's solid band must stand out from its faint one.
    const [bandA, bandB, overdueText] = shares("overdue-chip"), card = valueOf(mode, "surface-raised"), amber = valueOf(mode, "warning");
    for (const band of [bandA!, bandB!]) check(`${mode} overdue chip text on its ${band * 100}% band`, contrast(mix(amber, overdueText!, lean), mix(amber, band, card)), 4.5);
    const [barBand] = shares("overdue-bar");
    check(`${mode} overdue bar: the solid band against the faint one`, contrast(amber, mix(amber, barBand!, card)), 3);
  }
  assert.deepEqual(low, []);
});

test("a field's line shows on the shell, the panel and a card, and on the field's own colour, in both modes", () => {
  // Input, Textarea and Select are drawn with a 1px --border-strong line round the field colour (lib/plainField.ts). On a card the field colour is
  // the card's own in the dark palette, so the line alone says where the box is. The drawings' line (#333d50) is 1.56 to 1.77:1 on the dark
  // grounds, not the 3:1 of a figure (a line of 3:1 would be a lighter colour than the drawings'). The light line was 1.38:1 on the field colour;
  // it is now a step darker and holds the same floor as the dark one, 1.56:1, on every ground, so neither palette's box can quietly fade again.
  const low: string[] = [];
  for (const mode of ["light", "dark"] as const) for (const surface of ["surface-sunken", "background", "surface-raised", "surface-field"]) {
    const ratio = contrast(valueOf(mode, "border-strong"), valueOf(mode, surface));
    if (ratio < 1.56) low.push(`${mode} --border-strong on --${surface}: ${ratio.toFixed(2)} < 1.56`);
  }
  assert.deepEqual(low, []);
  // In the dark palette the field is the card's colour, which is why the line is there at all: should the two part, this test is the place to look again.
  assert.equal(valueOf("dark", "surface-field"), valueOf("dark", "surface-raised"));
});

test("light: an avatar's state dot is not its avatar's colour; a segmented track has a line, since panel and card are both white", () => {
  // The dot sits on the avatar's corner inside a 2px ring of the ground. In the light palette the duty colours and the state colours are about
  // as dark as each other (a running dot on a blue agent was 1.00:1, an idle dot on Leader's grey 1.27:1), so the dot takes a darker step of
  // its hue: at least 1.6:1 from the avatar it is most often the colour of, and still a state colour on the white ring (3:1).
  const dot = (state: string) => valueOf("light", `presence-${state}`);
  const low: string[] = [];
  const check = (label: string, ratio: number, floor: number) => { if (ratio < floor) low.push(`${label}: ${ratio.toFixed(2)} < ${floor}`); };
  check("running dot on a blue agent", contrast(dot("running"), valueOf("light", "role-blue")), 1.6);
  check("waiting dot on an amber agent", contrast(dot("waiting"), valueOf("light", "role-amber")), 1.6);
  check("idle dot on Leader's grey", contrast(dot("idle"), valueOf("light", "avatar-ink")), 1.6);
  check("idle dot on an unread duty's idle grey", contrast(dot("idle"), valueOf("light", "idle")), 1.6);
  for (const state of ["running", "waiting", "idle"]) for (const ground of ["surface-sunken", "background", "surface-raised"]) check(`${state} dot on --${ground}`, contrast(dot(state), valueOf("light", ground)), 3);
  assert.deepEqual(low, []);
  // The dark dots are the state colours, as drawn.
  for (const [state, colour] of [["running", "running"], ["waiting", "warning"], ["idle", "idle"]]) assert.match(blocks.dark, new RegExp(`--presence-${state}: var\\(--${colour}\\);`));
  // The track: white on white in the light palette without a line; the line is the control line. None in the dark palette, as drawn.
  assert.equal(valueOf("light", "background"), valueOf("light", "surface-raised"), "light panel and card are one white, which is why the track needs its line");
  assert.match(blocks.light, /--edge-track: inset 0 0 0 1px var\(--border-strong\);/);
  assert.match(blocks.dark, /--edge-track: 0 0 #0000;/);
});

test("figures grow, and move to a new reading, in 300 to 500ms; only two motions keep going; 减少动态效果 stops all of it", () => {
  const ms = (name: string) => Number(css.match(new RegExp(`--${name}:\\s*(\\d+)ms`))?.[1]);
  assert.deepEqual([ms("duration-grow-short"), ms("duration-grow"), ms("duration-grow-long")], [300, 400, 500]);
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const name of ["duration-grow-short", "duration-grow", "duration-grow-long"]) assert.match(reduced, new RegExp(`--${name}: 0ms`), `${name} is zero under reduced motion`);
  const moving = [...graphics.matchAll(/@utility ([\w-]+) \{[^}]*animation:([^;}]*)/g)].map(match => ({ name: match[1]!, value: match[2]! }));
  // fold-motion: a folded row opening or closing once per click (CollapsibleRow); it does not loop and stops under reduced motion like the rest.
  // card-arrive: a decision card that arrives after the first reading fades in once; undo-drain: the 5-second undo bar drains once (对话与确认).
  assert.deepEqual(moving.map(item => item.name).sort(), ["card-arrive", "figure-arc", "figure-grow-x", "figure-grow-y", "figure-pop", "fold-motion", "live-pulse", "step-spin", "undo-drain"]);
  assert.deepEqual(moving.filter(item => /infinite/.test(item.value)).map(item => item.name).sort(), ["live-pulse", "step-spin"], "the running dot and the step in progress are the only two that keep going");
  const stopped = graphics.match(/@media \(prefers-reduced-motion: reduce\) \{\s*([^{]*)\{\s*animation: none;/)?.[1] ?? "";
  for (const item of moving) assert.ok(stopped.includes(`.${item.name}`), `.${item.name} stops under reduced motion`);
  // Moving to a new reading is a transition on its own class, which stays on the node after the first growth; it stops too.
  const moves = [...graphics.matchAll(/@utility (figure-move-[\w-]+) \{ transition: [\w-]+ var\(--duration-grow[\w-]*\) var\(--ease-out\)(?:, opacity var\(--duration-grow-long\) step-start)?; \}/g)].map(match => match[1]!);
  assert.deepEqual(moves.sort(), ["figure-move-arc", "figure-move-x", "figure-move-y"]);
  const eased = graphics.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\s*([^{\n]*)\{ transition: none; \}/)?.[1] ?? "";
  for (const name of moves) assert.ok(eased.includes(`.${name}`), `.${name} does not move under reduced motion`);
  assert.doesNotMatch(graphics.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-fA-F]{3,8}\b|\d+m?s\b/, "graphics.css takes every colour and duration from tokens.css");
});

test("the idle grey is not a tone a lit part may take: it is too close to the unlit grey to tell them apart", () => {
  for (const mode of ["light", "dark"] as const) {
    const gap = contrast(valueOf(mode, "idle"), valueOf(mode, "figure-rest"));
    assert.ok(gap < 1.5, `${mode}: idle against the unlit grey is ${gap.toFixed(2)}, which is why the type leaves it out`);
  }
  const figures = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/components/figures.tsx"), "utf8");
  assert.match(figures, /export type LitTone = Exclude<Tone, "idle">;/);
  for (const component of ["DayBarsProps", "UnitGridProps"]) assert.match(figures, new RegExp(`export interface ${component} \\{[\\s\\S]*?tone\\?: LitTone \\| undefined;`), `${component} takes a lit tone`);
});
