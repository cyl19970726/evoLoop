// The graphic components of the visual language (docs/frontend/components.md, 图形组件), rendered to static markup: every figure has
// words for a screen reader, draws no reading as no reading, and takes its colour from a tone rather than a literal.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentAvatar, AvatarPlaceholder, Chip, DayBars, Icon, IconTile, Meter, PersonAvatar, Ring, StackedBar, StatusDot, Steps, TimeAxis, Timeline, UnitGrid, Waypoints,
  iconNames, roleToneAt, roleToneFor, roleTones, toneColor,
} from "../src/index.ts";

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
const count = (markup: string, pattern: RegExp) => markup.match(pattern)?.length ?? 0;
const source = (file: string) => readFileSync(join(import.meta.dirname, "../src", file), "utf8");

test("a tone is a token: eight duty colours, Leader's ink and four state colours", () => {
  assert.deepEqual([...roleTones], ["blue", "sky", "violet", "rose", "amber", "orange", "teal", "green"]);
  assert.equal(toneColor("teal"), "var(--role-teal)");
  assert.equal(toneColor("ink"), "var(--role-ink)");
  assert.deepEqual((["running", "waiting", "blocked", "idle"] as const).map(toneColor), ["var(--running)", "var(--warning)", "var(--danger)", "var(--idle)"]);
  // Handing colours out in list order: two duties share one only after eight.
  assert.deepEqual(Array.from({ length: 9 }, (_, index) => roleToneAt(index)), [...roleTones, "blue"]);
  assert.equal(roleToneFor("role-dev"), roleToneFor("role-dev"), "a duty's colour is stable");
  assert.ok(new Set(Array.from({ length: 60 }, (_, index) => roleToneFor(`role-${index}`))).size === roleTones.length, "every colour is reachable from an id");
});

test("Icon: the canvas's line weight, the faint fill where drawn, hidden unless it is given a name", () => {
  for (const name of iconNames) {
    const markup = html(h(Icon, { name }));
    assert.match(markup, new RegExp(`^<svg viewBox="0 0 (24 24|48 48)"[^>]*data-icon="${name}"[^>]*aria-hidden="true"`), `${name} is decoration by default`);
    assert.match(markup, /fill="none" stroke="currentColor"/, `${name} takes the text colour`);
    assert.match(markup, name === "tray" ? /stroke-width="2"/ : /stroke-width="1.7"/, `${name} line weight`);
    assert.doesNotMatch(markup, /NaN|undefined/, name);
  }
  // The three spaces, exactly as the canvas draws them (they were the shell's SpaceIcon).
  assert.match(html(h(Icon, { name: "today" })), /<g fill="currentColor" fill-opacity="0.18" stroke="none"><path d="M7 17a5 5 0 0 1 10 0Z"><\/path><\/g><path d="M3.5 17h17M7 17a5 5 0 0 1 10 0M12 6.5V9M5.3 10.3l1.7 1.7M18.7 10.3 17 12M8.5 20.5h7">/);
  assert.match(html(h(Icon, { name: "work" })), /<g[^>]*><rect x="4" y="4" width="16" height="16" rx="4"><\/rect><\/g><rect x="4" y="4" width="16" height="16" rx="4"><\/rect><path d="m8 10.2 1.7 1.7L13 8.6M8 15.5h8">/);
  assert.match(html(h(Icon, { name: "team" })), /<g[^>]*><circle cx="12" cy="6.5" r="2.8"><\/circle><\/g>/);
  assert.equal(count(html(h(Icon, { name: "today", filled: false })), /fill-opacity/g), 0, "the narrow tab bar draws the other spaces without the fill");
  assert.equal(count(html(h(Icon, { name: "search" })), /fill-opacity/g), 0, "an icon the canvas draws as a line has no fill");
  const named = html(h(Icon, { name: "check", label: "已完成", size: 16, strokeWidth: 2.4 }));
  assert.match(named, /width="16" height="16"[^>]*role="img" aria-label="已完成"[^>]*stroke-width="2.4"/);
  assert.doesNotMatch(named, /aria-hidden/);
  assert.match(html(h(Icon, { name: "progress", spin: true })), /class="[^"]*step-spin/, "only the step in progress turns");
  // One clock and one hollow circle, as the drawings draw them most (inventory A17).
  assert.match(html(h(Icon, { name: "clock" })), /<circle cx="12" cy="12" r="7.5"><\/circle><path d="M12 8v4l2.5 1.5"><\/path>/);
  assert.match(html(h(Icon, { name: "circle" })), /<circle cx="12" cy="12" r="8"><\/circle>/);
  assert.doesNotMatch(html(h(Icon, { name: "progress" })), /step-spin/);
  assert.match(html(h(Icon, { name: "team", "data-space-icon": "team" } as never)), /data-space-icon="team"/, "extra attributes pass through to the svg");
  assert.ok(iconNames.length >= 50, "the whole canvas set");
});

test("AgentAvatar: the duty's colour as a solid ground, one dark figure for the kind of work, the layer in the shape", () => {
  // As the canvas draws it (.av): the duty colour itself, not a tint; the figure in the dark on-role colour at 58% with a 2.2 line, never filled.
  const dev = html(h(AgentAvatar, { glyph: "code", tone: "teal", label: "功能开发" }));
  assert.match(dev, /^<span data-avatar="agent" data-shape="circle" data-tone="teal" data-glyph="code" role="img" aria-label="功能开发"/);
  assert.match(dev, /class="relative inline-flex shrink-0 items-center justify-center text-on-role"/, "the figure takes the dark colour that reads on every duty colour");
  assert.match(dev, /width:28px;height:28px;border-radius:50%;background-color:var\(--role-teal\)/, "28px by default, a circle, the duty's colour itself");
  assert.match(dev, /<svg viewBox="0 0 24 24" width="16.2" height="16.2" data-icon="code" aria-hidden="true"[^>]*stroke-width="2.2"/, "the figure is 58% of the avatar, with the 2.2 line");
  assert.match(dev, /<path d="m9 8-4 4 4 4M15 8l4 4-4 4">/, "the canvas's own brackets");
  assert.doesNotMatch(dev, /fill-opacity|clipPath|<circle cx="20"|#[0-9a-f]{6}/i, "no faint fill, no illustration, no literal colour");
  for (const tone of roleTones) assert.match(html(h(AgentAvatar, { glyph: "person", tone })), new RegExp(`background-color:var\\(--role-${tone}\\)`), tone);
  // Leader: the system layer's rounded square (9px at 28 and up, as drawn), on the text colour, with the flag.
  const leader = html(h(AgentAvatar, { glyph: "leader", tone: "ink", shape: "square", size: 36 }));
  assert.match(leader, /data-shape="square" data-tone="ink" data-glyph="leader"/);
  assert.match(leader, /width:36px;height:36px;border-radius:9px;background-color:var\(--avatar-ink\)/);
  assert.match(leader, /<path d="M7 20.5V4.5M7 5h10l-2.5 3.5L17 12H7">/, "the flag, its pole one unit in from the icon's");
  assert.match(html(h(AgentAvatar, { glyph: "leader", tone: "ink", shape: "square", size: 18 })), /border-radius:5.7\d*px/, "a small square keeps its share of corner");
  const tokens = source("tokens.css"), darkAt = tokens.indexOf(':root[data-theme="dark"]'), light = tokens.slice(0, darkAt), dark = tokens.slice(darkAt);
  assert.match(dark, /--avatar-ink: #eceff4;/); assert.match(dark, /--on-role: #0b0e14;/, "dark: Leader on the text colour, every figure in the canvas's #0b0e14");
  assert.match(light, /--avatar-ink: #7a8393;/, "light: a ground that shows on the light shell");
  // A duty that is not read claims no colour and no kind of work: the idle grey with a person.
  const unread = html(h(AgentAvatar, {}));
  assert.match(unread, /data-glyph="person"[^>]*aria-hidden="true"/);
  assert.match(unread, /background-color:var\(--idle\)/);
  assert.doesNotMatch(unread, /data-tone=/);
  // Under 22px the canvas drops the inner detail: the document loses its lines of text, the magnifier its tick.
  assert.match(html(h(AgentAvatar, { glyph: "document", tone: "violet", size: 18 })), /data-glyph="document"[\s\S]*data-icon="file"/);
  assert.match(html(h(AgentAvatar, { glyph: "search-check", tone: "amber", size: 18 })), /data-icon="search"/);
  assert.match(html(h(AgentAvatar, { glyph: "document", tone: "violet", size: 24 })), /data-icon="document"/);
});

test("AgentAvatar: the state is a dot at the corner in all three states, told apart by colour and said in words", () => {
  for (const [presence, paint, word] of [["running", "var(--presence-running)", "运行中"], ["waiting", "var(--presence-waiting)", "等你"], ["idle", "var(--presence-idle)", "空闲"]] as const) {
    const named = html(h(AgentAvatar, { glyph: "code", tone: "blue", presence, label: "功能开发" }));
    assert.match(named, new RegExp(`^<span[^>]*role="img" aria-label="功能开发，${word}"`), presence);
    const dot = named.match(new RegExp(`<span aria-hidden="true" data-presence="${presence}" data-mark="dot"[^>]*>`))?.[0] ?? "";
    assert.ok(dot, `${presence} is a dot`);
    assert.match(dot, /class="ground-ring absolute box-border rounded-full"/, "round, ringed in the surface behind it");
    assert.match(dot, new RegExp(`style="width:9px;height:9px;right:-2px;bottom:-2px;background-color:${paint.replace(/[()]/g, "\\$&")}"`), `${presence}: 9px, ${paint}`);
    const unnamed = html(h(AgentAvatar, { glyph: "code", presence }));
    assert.doesNotMatch(unnamed, /role="img"/);
    assert.match(unnamed, new RegExp(`<span class="sr-only">${word}</span>`), `${presence} is still said when the name is printed beside`);
  }
  assert.doesNotMatch(html(h(AgentAvatar, { glyph: "code", presence: "waiting" })), /diamond|ring"|rotate-45/, "no other shape");
  assert.match(html(h(AgentAvatar, { glyph: "code", presence: "idle", size: 18 })), /width:7px;height:7px/, "a smaller dot on the smallest avatar");
  assert.match(html(h(AgentAvatar, { glyph: "code", presence: "idle", size: 56 })), /width:11px;height:11px/);
  assert.doesNotMatch(html(h(AgentAvatar, { glyph: "code" })), /data-presence/, "no state given, no dot");
  assert.match(html(h(AgentAvatar, { glyph: "message", presence: "waiting", presenceLabel: "等你回答", label: "需求" })), /aria-label="需求，等你回答"/);
  // The ring of the dot takes the colour of the surface behind the avatar.
  assert.match(html(h(AgentAvatar, { glyph: "code", presence: "running", ground: "card", size: 36 })), /--figure-ground:var\(--surface-raised\);width:36px;height:36px/);
  assert.match(html(h(AgentAvatar, { glyph: "code", presence: "running" })), /--figure-ground:var\(--surface-sunken\)/, "the rails by default");
});

test("AvatarPlaceholder and PersonAvatar: an empty seat is a dashed circle with its figure; the reader is 你", () => {
  const seat = html(h(AvatarPlaceholder, { label: "复盘，未配置", glyph: "replay", size: 36 }));
  assert.match(seat, /^<span role="img" aria-label="复盘，未配置" data-avatar="seat" data-glyph="replay"/);
  assert.match(seat, /class="seat-outline [^"]*rounded-full border-\[1.5px\] border-dashed text-muted-foreground/, "round, 1.5px dashed, the figure muted");
  // The outline's colour is the canvas's line in the dark palette; the light palette's line is too faint for a seat, so it takes the unlit-figure colour.
  assert.match(source("graphics.css"), /\.seat-outline \{ border-color: var\(--figure-rest\); \}\n:root\[data-theme="dark"\] \.seat-outline \{ border-color: var\(--border-strong\); \}/);
  assert.match(seat, /style="width:36px;height:36px"/);
  assert.match(seat, /data-icon="replay"[^>]*stroke-width="2.2"[^>]*><path d="M5 12a7 7 0 1 0 2.3-5.2M5 5v3.5h3.5">/, "the turn back without the clock hands");
  assert.doesNotMatch(seat, /background-color|data-shape="square"/, "no ground, never a square");
  const bare = html(h(AvatarPlaceholder, { label: "还没有人承接" }));
  assert.doesNotMatch(bare, /<svg/, "a seat with no figure is the dashed circle alone");
  assert.match(bare, /width:28px;height:28px/);
  // People: the text colour with one dark character, as the canvas draws the reader.
  const me = html(h(PersonAvatar, { name: "zuhriddin", self: true, size: 34 }));
  assert.match(me, /^<span aria-hidden="true" data-avatar="person" class="[^"]*rounded-full bg-ink font-semibold text-on-ink"/);
  assert.match(me, />你<\/span>$/);
  assert.match(me, /width:34px;height:34px;font-size:14px/);
  assert.match(html(h(PersonAvatar, { name: "zuhriddin" })), />Z<\/span>$/, "someone else is the first character of their name");
  assert.match(html(h(PersonAvatar, { name: "  " })), />\?<\/span>$/);
});

test("Chip, StatusDot and IconTile: a tone, never a literal; overdue is stripes; the running dot is the one that pulses", () => {
  const chip = html(h(Chip, { tone: "teal" }, "等你验收"));
  assert.match(chip, /^<span data-tone="teal" style="--tone:var\(--role-teal\)" class="[^"]*tone-chip[^"]*">/);
  assert.match(chip, /rounded-\(--radius-pill\)/, "a tag's corner, not a capsule");
  assert.match(chip, />等你验收</);
  assert.match(html(h(Chip, null, "业务层")), /--tone:var\(--role-ink\)/, "ink by default");
  assert.doesNotMatch(chip, /--tone-text/, "a chip's text is its tone leaned towards white or black");
  assert.match(html(h(Chip, { tone: "idle" }, "空闲")), /style="--tone:var\(--idle\);--tone-text:var\(--text-muted\)"/, "except idle: the idle grey is not a text colour, so the words take the muted text colour");
  assert.match(source("graphics.css"), /color: var\(--tone-text, color-mix\(in srgb, var\(--tone\) 82%, var\(--tone-lean\)\)\);/);
  const live = html(h(Chip, { tone: "running", live: true }, "运行中"));
  assert.match(live, /<span aria-hidden="true" data-tone="running" data-live="" class="[^"]*live-pulse[^"]*" style="--tone:var\(--running\);width:7px;height:7px">/);
  assert.equal(count(html(h(Chip, { tone: "running" }, "运行中")), /live-pulse/g), 0, "a chip stands still unless it is live");
  const overdue = html(h(Chip, { overdue: true, tone: "blue" }, "待回看"));
  assert.match(overdue, /data-tone="overdue"[^>]*class="[^"]*overdue-chip/);
  assert.doesNotMatch(overdue, /tone-chip/, "the stripes replace the tone");
  assert.match(html(h(Chip, { icon: h(Icon, { name: "clock" }) }, "试行中")), /<span aria-hidden="true" class="[^"]*\[&amp;&gt;svg\]:size-4[^"]*"><svg/);
  assert.match(html(h(StatusDot, { tone: "waiting", label: "等你" })), /^<span role="img" aria-label="等你" data-tone="waiting"/);
  assert.match(html(h(StatusDot, { tone: "idle" })), /^<span aria-hidden="true"/);
  const tile = html(h(IconTile, { tone: "violet", size: 36, icon: h(Icon, { name: "branch" }) }));
  assert.match(tile, /^<span aria-hidden="true" data-tone="violet" class="[^"]*tone-tile[^"]*rounded-tile-lg[^"]*" style="--tone:var\(--role-violet\);width:36px;height:36px">/);
  // The drawings round a tile by its size: 11px at 36, 10px at 32, 9px at 28 (audit 〇-8, inventory A16).
  assert.match(html(h(IconTile, { size: 32, icon: h(Icon, { name: "branch" }) })), /class="[^"]*\brounded-md\b[^"]*"/);
  assert.match(html(h(IconTile, { size: 28, icon: h(Icon, { name: "branch" }) })), /class="[^"]*\brounded-tile-sm\b[^"]*"/);
  assert.match(html(h(IconTile, { label: "待我决定", icon: h(Icon, { name: "branch" }) })), /^<span role="img" aria-label="待我决定"/);
});

test("Ring: a share of a whole with its reading in words; no reading, a number that is not finite included, is a dashed ring", () => {
  const ring = html(h(Ring, { percent: 62, label: "上下文已用 62%" }));
  assert.match(ring, /^<span role="img" aria-label="上下文已用 62%" data-figure="ring"/);
  assert.match(ring, /<svg aria-hidden="true" viewBox="0 0 80 80" width="88" height="88"/);
  assert.match(ring, /<circle cx="40" cy="40" r="32" stroke="var\(--border-strong\)" stroke-width="8"><\/circle>/, "the track");
  assert.match(ring, /pathLength="100" stroke-width="8" stroke-linecap="round" transform="rotate\(-90 40 40\)" class="tone-stroke glow-arc figure-move-arc figure-arc" style="stroke-dasharray:62 100"/, "the arc starts at twelve o'clock; its length is a style, so a new reading is a transition from the last one");
  assert.match(ring, /<span aria-hidden="true"[^>]*font-numeric[^>]*style="font-size:22px">62%<\/span>/);
  // Zero: the arc is there at no length and hidden, not taken out, so that a reading coming back from zero moves there from zero.
  const zero = html(h(Ring, { percent: 0, label: "还没用" }));
  assert.match(zero, /<circle data-empty="" cx="40" cy="40" r="32" pathLength="100"[^>]*class="tone-stroke glow-arc figure-move-arc figure-arc" style="stroke-dasharray:0 100">/);
  assert.match(zero, />0%<\/span>/);
  assert.doesNotMatch(ring, /data-empty/, "an arc with a length is shown");
  assert.match(html(h(Ring, { percent: 50, label: "一半", size: 56 }, "3/6")), /style="font-size:14px">3\/6</, "the middle can be given, and scales with the ring");
  // Out of range: the arc cannot pass a full turn, and the number still says the reading, as the label does.
  const over = html(h(Ring, { percent: 140, label: "上下文已用 140%，超出上限" }));
  assert.match(over, /stroke-dasharray:100 100/);
  assert.match(over, />140%<\/span>/, "the middle and the label say the same thing");
  const under = html(h(Ring, { percent: -5, label: "负数" }));
  assert.match(under, /data-empty=""[^>]*style="stroke-dasharray:0 100"/); assert.match(under, />-5%<\/span>/);
  // No reading. NaN (0 divided by 0) and Infinity are not readings either, and are never printed.
  for (const percent of [null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const none = html(h(Ring, { percent, label: "上下文用量还没有读到" }));
    assert.match(none, /aria-label="上下文用量还没有读到"/);
    assert.match(none, /stroke="var\(--figure-rest\)" stroke-width="2" stroke-dasharray="4 4"/, `${percent}: a dashed ring that shows on every surface`);
    assert.match(none, />—<\/span>/);
    assert.doesNotMatch(none, /NaN|Infinity|\d%|figure-arc|figure-move-arc|border-strong/, `${percent} is not drawn as a reading: no arc at all, not one of no length`);
  }
});

test("Meter and DayBars: usage against a limit and across the last days, today lit; what is not a number is no reading", () => {
  const meter = html(h(Meter, { percent: 43, label: "用了今天上限的 43%" }));
  assert.match(meter, /^<span role="img" aria-label="用了今天上限的 43%" data-figure="meter" style="--tone:var\(--role-blue\)" class="[^"]*h-2[^"]*bg-line-strong[^"]*">/);
  assert.match(meter, /<span class="figure-move-x figure-grow-x tone-fill block h-full rounded-full" style="width:43%"><\/span>/);
  assert.match(html(h(Meter, { percent: 20, label: "细", thin: true })), /h-1\.5/);
  assert.match(html(h(Meter, { percent: 250, label: "超出" })), /width:100%/, "past the limit the bar is full, not wider than its track");
  for (const percent of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
    const none = html(h(Meter, { percent, label: "用量还没有读到" }));
    assert.match(none, /border border-dashed border-figure-rest/, `${percent}: an empty dashed track`);
    assert.doesNotMatch(none, /tone-fill|bg-line-strong|width:/, `${percent} is not a zero-length bar, and not a full one`);
  }

  const bars = html(h(DayBars, { values: [35, 58, 46, 88, 70, 30, 44], label: "最近 7 天的用量（万），今天在最右" }));
  assert.match(bars, /^<span role="img" aria-label="最近 7 天的用量（万），今天在最右：35、58、46、88、70、30、44" data-figure="day-bars"/, "the numbers are in the spoken name");
  assert.equal(count(bars, /figure-grow-y/g), 7);
  assert.equal(count(bars, /data-now=""/g), 1);
  assert.equal(count(bars, /bg-figure-rest/g), 6, "the other days are the colour of a figure's unlit part, not of a track");
  assert.match(bars, /<span class="[^"]*tone-fill glow-now" style="height:50%;animation-delay:180ms" data-now=""><\/span><\/span>$/, "the last column is today: lit, and half of the tallest");
  assert.match(bars, /style="height:100%;animation-delay:90ms"/, "the tallest column fills the height; columns start 30ms apart");
  assert.equal(count(html(h(DayBars, { values: [1, 2], current: null, label: "两天" })), /data-now/g), 0);
  assert.match(html(h(DayBars, { values: [50], max: 200, label: "对着上限" })), /height:25%/);
  assert.match(html(h(DayBars, { values: [0, 0], label: "没有用量" })), /height:0%/, "all zero is flat, not a division by zero");
  assert.match(html(h(DayBars, { values: [], label: "没有天数" })), /aria-label="没有天数"/);
  // A day without a reading (null, NaN) is a dashed mark on the baseline; it does not flatten the other days and is not a zero.
  const gap = html(h(DayBars, { values: [20, Number.NaN, null, 40], label: "四天" }));
  assert.match(gap, /aria-label="四天：20、无读数、无读数、40"/);
  assert.equal(count(gap, /data-no-reading=""/g), 2);
  assert.equal(count(gap, /border-t border-dashed border-figure-rest/g), 2);
  assert.match(gap, /height:50%/, "the other days keep their height against the tallest real reading");
  assert.match(gap, /height:100%/);
  assert.doesNotMatch(gap, /NaN/);
  assert.match(html(h(DayBars, { values: [10, 20], max: Number.NaN, label: "上限算不出来" })), /height:50%[\s\S]*height:100%/, "a limit that is not a number is ignored");
  // Numbers are said to two places at most: the sum of 0.1 and 0.2 is 0.3, not a tail of digits.
  assert.match(html(h(DayBars, { values: [0.1 + 0.2, 1 / 3, 12, 2.5], label: "小数" })), /aria-label="小数：0\.3、0\.33、12、2\.5"/);
});

test("StackedBar and UnitGrid: a total split between several, and a count of few", () => {
  const states = html(h(StackedBar, { label: "9 个智能体的状态", legend: true,
    segments: [{ value: 4, tone: "running", label: "运行中" }, { value: 1, tone: "waiting", label: "等你" }, { value: 4, tone: "idle", label: "空闲" }] }));
  assert.match(states, /<span role="img" aria-label="9 个智能体的状态：运行中 4、等你 1、空闲 4" class="[^"]*h-3 gap-0\.5[^"]*">/, "each part's name and number are in the spoken name");
  assert.match(states, /class="figure-move-x figure-grow-x tone-fill" style="--tone:var\(--running\);width:44\.4444[0-9]*%" data-tone="running"/);
  assert.match(states, /<b class="[^"]*font-numeric[^"]*">4<\/b>运行中/, "the legend prints each number and name");
  const partial = html(h(StackedBar, { label: "用量（万）", total: 800, segments: [{ value: 86, tone: "blue" }, { value: 0, tone: "sky" }, { value: 64, tone: "violet" }] }));
  assert.match(partial, /aria-label="用量（万）：86、0、64"/);
  assert.match(partial, /width:10\.75%/, "against the limit, so the unused part of the track stays empty");
  assert.equal(count(partial, /figure-grow-x/g), 2, "a segment of zero is not drawn");
  assert.doesNotMatch(partial, /<b/, "no legend unless asked");
  const span = html(h(StackedBar, { thin: true, label: "试行，单位天", segments: [{ value: 14, tone: "idle", label: "到回看日" }, { value: 5, tone: "waiting", overdue: true, label: "已过回看日" }] }));
  assert.match(span, /aria-label="试行，单位天：到回看日 14、已过回看日 5" class="[^"]*h-2[^"]*"/);
  assert.match(span, /class="figure-move-x figure-grow-x overdue-bar" style="[^"]*" data-tone="overdue"/, "the stretch past the date is stripes");
  assert.match(html(h(StackedBar, { label: "没有", segments: [] })), /<span role="img" aria-label="没有" class="[^"]*"><\/span>/, "nothing to split is an empty track");
  // A part that is not a number takes no room and is said and printed as no reading; the other parts are still drawn.
  const broken = html(h(StackedBar, { label: "用量", legend: true, segments: [{ value: 30, tone: "blue", label: "功能开发" }, { value: Number.NaN, tone: "violet", label: "文档与架构" }, { value: null, tone: "teal", label: "CI/CD 优化" }, { value: 10, tone: "amber", label: "方案审阅" }] }));
  assert.match(broken, /aria-label="用量：功能开发 30、文档与架构 无读数、CI\/CD 优化 无读数、方案审阅 10（2 项没有读数）"/, "the spoken name says how many parts are not counted");
  assert.equal(count(broken, /figure-grow-x/g), 2);
  assert.match(broken, /width:75%[\s\S]*width:25%/);
  assert.equal(count(broken, /<b class="[^"]*">—<\/b>/g), 2);
  assert.doesNotMatch(broken, /NaN/);
  // The parts that were read must not look like the whole: after them a dashed gap, cut into the bar, says something is not counted.
  assert.match(broken, /data-tone="amber"><\/span><span data-missing="" class="ground-fill box-border w-3 flex-none border border-dashed border-figure-rest"><\/span><\/span>/);
  assert.equal(count(states + partial + span, /data-missing/g), 0, "no gap when every part was read");
  // Every part unread is no reading of the whole: a dashed bar, not the solid empty track that parts of zero give.
  const unread = html(h(StackedBar, { label: "用量", legend: true, segments: [{ value: null, tone: "blue", label: "功能开发" }, { value: Number.NaN, tone: "violet", label: "文档与架构" }] }));
  assert.match(unread, /<span role="img" aria-label="用量：功能开发 无读数、文档与架构 无读数（2 项没有读数）" data-unread="" class="[^"]*border border-dashed border-figure-rest">/);
  assert.doesNotMatch(unread.match(/<span role="img"[^>]*>/)![0], /bg-line-strong/);
  assert.equal(count(unread, /figure-grow-x|data-missing/g), 0);
  const zeros = html(h(StackedBar, { label: "用量", segments: [{ value: 0, tone: "blue" }, { value: 0, tone: "violet" }] }));
  assert.match(zeros, /aria-label="用量：0、0" class="[^"]*bg-line-strong">/, "all zero is a reading: a solid, empty track");
  assert.doesNotMatch(zeros, /data-unread|border-dashed/);
  assert.match(html(h(StackedBar, { label: "小数", legend: true, segments: [{ value: 0.1 + 0.2, tone: "blue", label: "甲" }] })), /aria-label="小数：甲 0\.3"[\s\S]*>0\.3<\/b>甲/);
  assert.match(html(h(StackedBar, { label: "上限算不出来", total: Number.NaN, segments: [{ value: 1, tone: "blue" }, { value: 3, tone: "sky" }] })), /width:25%[\s\S]*width:75%/, "a limit that is not a number is ignored");

  const units = html(h(UnitGrid, { total: 24, filled: 6, label: "24 项未关闭任务里 6 项在推进" }));
  assert.match(units, /^<span role="img" aria-label="24 项未关闭任务里 6 项在推进" data-figure="unit-grid" class="[^"]*" style="--tone:var\(--role-blue\);grid-template-columns:repeat\(12, 8px\)">/);
  assert.equal(count(units, /<span[^>]*style="width:8px;height:8px"/g), 24);
  assert.equal(count(units, /data-lit=""/g), 6);
  assert.equal(count(units, /figure-pop tone-fill glow-unit/g), 6);
  assert.equal(count(units, /bg-figure-rest/g), 18, "the squares not reached show on every surface");
  const overdue = html(h(UnitGrid, { total: 9, filled: 7, overdue: true, label: "9 个职责里 7 个已过回看日" }));
  assert.match(overdue, /repeat\(9, 8px\)/, "fewer than twelve sit in one row");
  assert.equal(count(overdue, /overdue-unit/g), 7);
  assert.doesNotMatch(overdue, /tone-fill/);
  assert.equal(count(html(h(UnitGrid, { total: 3, filled: 9, label: "多于总数" })), /data-lit/g), 3, "never more lit than there are");
  // More than the grid can draw: 144 squares that show the share, and neither "some" as none nor "not all" as all.
  const lit = (total: number, filled: number) => count(html(h(UnitGrid, { total, filled, label: "比例" })), /data-lit/g);
  assert.equal(count(html(h(UnitGrid, { total: 200, filled: 150, label: "比例" })), /width:8px/g), 144);
  assert.equal(lit(200, 150), 108, "150 of 200 is three quarters of the squares, not all of them");
  assert.equal(lit(5000, 0), 0); assert.equal(lit(5000, 5000), 144);
  assert.equal(lit(5000, 1), 1, "a few of many still light one square"); assert.equal(lit(5000, 4999), 143, "almost all is not all");
  assert.equal(lit(144, 100), 100, "up to 144 it is one square each");
  // No reading: dashed squares, none lit. A total that is not a number is one dashed square, not an empty space.
  for (const filled of [null, Number.NaN]) {
    const unknown = html(h(UnitGrid, { total: 24, filled, label: "在推进的个数还没有读到" }));
    assert.equal(count(unknown, /border border-dashed border-figure-rest/g), 24, `${filled}`);
    assert.doesNotMatch(unknown, /data-lit|bg-figure-rest|tone-fill/);
  }
  const noTotal = html(h(UnitGrid, { total: Number.NaN, filled: 3, label: "总数没有读到" }));
  assert.equal(count(noTotal, /border border-dashed border-figure-rest/g), 1);
  assert.doesNotMatch(noTotal, /data-lit|NaN/);
  assert.equal(count(html(h(UnitGrid, { total: 0, filled: 0, label: "一个也没有" })), /width:8px/g), 0, "none is none: no squares");
});

test("Steps: done, in progress and to come, said in words; only the step in progress glows", () => {
  const steps = [{ label: "承接", note: "已接受" }, { label: "进行", note: "现在" }, { label: "交付", note: "还没有" }, { label: "验收", note: "等交付" }];
  const bar = html(h(Steps, { steps, current: 1 }));
  assert.match(bar, /^<ol aria-label="进度：进行，第 2 步，共 4 步" data-figure="steps"[^>]*style="--tone:var\(--role-blue\);--figure-ground:var\(--surface-raised\);grid-template-columns:repeat\(4, minmax\(0, 1fr\)\)">/);
  assert.deepEqual([...bar.matchAll(/<li data-state="(\w+)"/g)].map(match => match[1]), ["done", "current", "todo", "todo"]);
  assert.equal(count(bar, /aria-current="step"/g), 1);
  assert.equal(count(bar, /glow-current/g), 1);
  assert.equal(count(bar, /data-icon="check"/g), 1, "a done step carries a tick");
  assert.match(bar, /承接<span class="sr-only">，已完成<\/span>[\s\S]*进行<span class="sr-only">，进行中<\/span>[\s\S]*交付<span class="sr-only">，未开始<\/span>/);
  assert.match(bar, />已接受</);
  assert.doesNotMatch(bar, /animate|step-spin|live-pulse/, "the bar itself does not move");
  const compact = html(h(Steps, { steps, current: 1, compact: true, ground: "panel" }));
  assert.match(compact, /--figure-ground:var\(--background\)/);
  assert.doesNotMatch(compact, /已接受|data-icon/, "the compact bar has no second line and no ticks");
  assert.match(html(h(Steps, { steps, current: 4 })), /^<ol aria-label="进度：4 步都已完成"/);
  assert.equal(count(html(h(Steps, { steps, current: 4 })), /data-state="done"/g), 4);
  const idle = html(h(Steps, { steps, current: -1 }));
  assert.match(idle, /^<ol aria-label="进度：还没有开始，共 4 步"/);
  assert.equal(count(idle, /data-state="todo"/g), 4);
  assert.match(html(h(Steps, { steps, current: 2, label: "交付中" })), /^<ol aria-label="交付中"/);
  // A position that is not a number is no reading: nothing is marked done or current, and the words do not say "undefined" or "NaN".
  const unread = html(h(Steps, { steps, current: Number.NaN }));
  assert.match(unread, /^<ol aria-label="进度：没有读到，共 4 步"/);
  assert.equal(count(unread, /data-state="todo"/g), 4);
  assert.doesNotMatch(unread, /NaN|undefined|aria-current/);
});

test("TimeAxis: dates placed against today; the current one glows; a flagged one is amber and said in words", () => {
  const marks = [{ at: 4, label: "12-02", current: true }, { at: 9, label: "12-07" }, { at: 11, label: "12-09", tone: "waiting" as const, flagged: "没人在推" }, { at: 18, label: "12-16" }];
  const axis = html(h(TimeAxis, { start: 0, end: 18, today: 0, marks, label: "时间线：今天 11-28，四个里程碑" }));
  assert.match(axis, /^<div role="img" aria-label="时间线：今天 11-28，四个里程碑；12-09 没人在推" data-figure="time-axis"/, "what a flagged mark means is in the spoken name, said by the figure itself");
  assert.match(axis, /<span data-mark="today" class="[^"]*" style="left:0%"><span class="[^"]*">今天<\/span><span class="rotate-45[^"]*bg-foreground/, "today is a diamond in the text colour");
  assert.match(axis, /data-mark="current" style="--tone:var\(--role-blue\);left:22\.2222[0-9]*%"/);
  // As the canvas draws it: the milestone nobody is working towards is the same hollow circle as every date, in amber; its words are in the axis's name.
  assert.match(axis, /data-mark="date" data-flagged="" style="--tone:var\(--warning\);left:61\.1111[0-9]*%"[^>]*>(<span[^>]*>12-09<\/span>)<span class="box-border rounded-full ground-fill tone-edge border-\[3px\] size-3">/);
  assert.equal(count(axis, /box-border rounded-full/g), 4, "every date is a circle");
  assert.doesNotMatch(axis, /radius-unit\) ground-fill/, "no square date");
  assert.match(axis, /left:100%/);
  assert.equal(count(axis, /glow-current/g), 1);
  assert.equal(count(html(h(TimeAxis, { start: 0, end: 18, marks, label: "没有今天" })), /data-mark="today"/g), 0);
  assert.match(html(h(TimeAxis, { start: 0, end: 18, today: 40, todayLabel: "现在", marks: [], label: "今天在右端之外" })), /style="left:100%"><span class="[^"]*">现在</, "a date off the axis stops at its end");
  const compact = html(h(TimeAxis, { compact: true, start: 0, end: 18, today: 0, label: "窄屏", marks: [{ at: 9, label: "12-07", hideLabel: true }] }));
  assert.match(compact, /h-10/);
  assert.match(compact, /<span class="[^"]*invisible">12-07<\/span>/, "a hidden date keeps its dot on the line");
  assert.match(html(h(TimeAxis, { start: 5, end: 5, marks: [{ at: 5, label: "同一天" }], label: "零跨度" })), /left:0%/, "no span is not a division by zero");
  // A date that is not a number has no place on the line: it is left out, not put at the start as if it were due today.
  const unplaced = html(h(TimeAxis, { start: 0, end: 18, today: Number.NaN, marks: [{ at: Number.NaN, label: "没有日期" }, { at: 9, label: "12-07" }], label: "其中一个读不到" }));
  assert.equal(count(unplaced, /data-mark=/g), 1);
  assert.doesNotMatch(unplaced, /NaN|没有日期|data-mark="today"/);
  assert.doesNotMatch(html(h(TimeAxis, { start: 0, end: 18, marks: [{ at: Number.NaN, label: "12-09", flagged: "没人在推" }], label: "没画出来的不说" })), /没人在推/, "a mark that is not drawn is not described");
  // Ends that are not numbers are no reading of the span: a dashed line with nothing on it, said so, instead of today and every date piled at the start.
  for (const [start, end] of [[Number.NaN, 18], [0, Number.NaN], [Number.NEGATIVE_INFINITY, 18], [0, Number.POSITIVE_INFINITY]] as const) {
    const bare = html(h(TimeAxis, { start, end, today: 0, marks, label: "里程碑时间线" }));
    assert.match(bare, /^<div role="img" aria-label="里程碑时间线：时间范围没有读到" data-figure="time-axis" data-unread=""/, `${start} to ${end}`);
    assert.match(bare, /border-t-2 border-dashed border-figure-rest/);
    assert.equal(count(bare, /data-mark=/g), 0, `${start} to ${end}: nothing is placed`);
    assert.doesNotMatch(bare, /NaN|left:|没人在推|bg-line-strong/);
  }
});

test("Timeline: who did what in order; the event in progress is the one mark that turns", () => {
  const list = html(h(Timeline, { label: "进展", items: [
    { avatar: h(AgentAvatar, { glyph: "leader", tone: "ink", shape: "square", size: 24 }), title: "Leader 把这项任务交给功能开发", meta: "09:12" },
    { current: true, tone: "blue", title: "正在改导航表", meta: "现在" },
  ] }));
  assert.match(list, /^<ol aria-label="进展" data-figure="timeline"/);
  assert.equal(count(list, /<li/g), 2);
  assert.equal(count(list, /aria-current="step"/g), 1);
  assert.equal(count(list, /step-spin/g), 1);
  assert.match(list, /style="--tone:var\(--role-blue\)"><svg[^>]*data-icon="progress"/, "the turning mark takes the colour of whoever is doing it");
  assert.match(list, /<span class="font-semibold text-running"><span class="sr-only">进行中：<\/span>正在改导航表<\/span>/);
  assert.match(list, />09:12</);
  assert.match(html(h(Timeline, { items: [{ current: true, title: "进行" }] })), /--tone:var\(--running\)/, "the running blue when no duty colour is given");
});

test("Waypoints: evenly spaced nodes, each in its own tone, filled or hollow, every one said in words; narrow screens scroll instead of squeezing", () => {
  const points = [
    { label: "实例换到 Codex 0.170.0", note: "12-03 · 已达成", tone: "idle" as const, filled: true, description: "任务全部关闭" },
    { label: "第一批任务做完", note: "12-04 · 等你回看", tone: "waiting" as const, filled: false, description: "还有任务没关" },
    { label: "知道哪个模型适合哪类工作", note: "12-04 · 等你回看", tone: "waiting" as const, filled: true },
    { label: "只看工作台就读懂项目", note: "12-10 · 在做", tone: "running" as const },
  ];
  const path = html(h(Waypoints, { points, label: "四个里程碑按到期日排开" }));
  // Two layers: the box that scrolls sideways is the one the keyboard focuses (with a visible ring); the image inside it is what is named.
  assert.match(path, /^<div tabindex="0" data-figure-scroll="" class="overflow-x-auto rounded-sm outline-none focus-visible:shadow-\[var\(--focus-ring\)\]" style="--figure-ground:var\(--surface-raised\)"><div role="img" aria-label="四个里程碑按到期日排开：实例换到 Codex 0.170.0，12-03 · 已达成，任务全部关闭；第一批任务做完，12-04 · 等你回看，还有任务没关；知道哪个模型适合哪类工作，12-04 · 等你回看；只看工作台就读懂项目，12-10 · 在做" data-figure="waypoints">/);
  assert.doesNotMatch(path, /role="img"[^>]*tabindex/, "the image itself is never a focus stop");
  // Even spacing with a floor: two nodes on the same day sit side by side, and below the floor the row scrolls.
  assert.match(path, /style="grid-template-columns:repeat\(4, minmax\(6.5rem, 1fr\)\)"/);
  assert.equal(count(path, /data-point=""/g), 4);
  assert.equal(count(path, /data-filled=""/g), 2, "filled only where asked");
  assert.match(path, /data-tone="waiting" style="--tone:var\(--warning\)"/);
  assert.match(path, /data-tone="running" style="--tone:var\(--running\)"/);
  assert.equal(count(path, /tone-edge tone-fill/g), 2);
  assert.equal(count(path, /tone-edge ground-fill/g), 2, "a hollow node shows the surface behind it");
  // The connector stops at both ends; nothing glows, since no node is "now".
  assert.equal(count(path, /h-0\.5 flex-1 bg-line-strong/g), 6);
  assert.doesNotMatch(path, /glow-|live-pulse|step-spin/);
  // The second line speaks in the tone, except the idle grey, which is never a text colour.
  assert.match(path, /class="text-caption leading-\(--leading-tight\) text-muted-foreground">12-03 · 已达成</);
  assert.match(path, /class="text-caption leading-\(--leading-tight\) tone-ink">12-10 · 在做</);
  assert.match(html(h(Waypoints, { points, label: "窄", minPointWidth: "8rem", ground: "panel" })), /--figure-ground:var\(--background\)[\s\S]*minmax\(8rem, 1fr\)/);
  // No nodes is no reading: a dashed line, said as such.
  const empty = html(h(Waypoints, { points: [], label: "里程碑路径" }));
  assert.match(empty, /aria-label="里程碑路径：没有节点"[^>]*data-unread=""/);
  assert.match(empty, /border-dashed border-figure-rest/);
  assert.doesNotMatch(empty, /data-point/);
});

test("the graphic components write no colour, size or radius of their own", () => {
  for (const file of ["components/icon.tsx", "components/chip.tsx", "components/figures.tsx", "components/progress.tsx", "lib/tone.ts", "graphics.css"]) {
    assert.doesNotMatch(source(file), /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${file} hard-codes a colour`);
  }
  for (const file of ["components/chip.tsx", "components/figures.tsx", "components/progress.tsx"]) {
    assert.doesNotMatch(source(file), /animate-(spin|pulse|ping|bounce)/, `${file} uses only the motion in graphics.css`);
  }
});

test("a figure grows from zero once: the growth class is dropped after it has played, the move to a new reading stays", () => {
  const figures = source("components/figures.tsx");
  assert.doesNotMatch(figures, /revision|replay/, "nothing restarts the growth on a re-read");
  const keys = [...figures.matchAll(/key=\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(keys.length >= 4);
  for (const key of keys) assert.equal(key, "index", "a part keeps its place by position, whatever it reads");
  // CSS plays an animation again when its node is moved in the tree or shown after display:none. So growing (the animation) and
  // moving to a new reading (the transition) are separate classes, and the component takes the first one off once it has played.
  assert.match(figures, /onAnimationEnd/, "the end of the first growth is noticed");
  assert.match(figures, /getComputedStyle\(node\)\.animationName === "none"/, "and so is there being nothing to play (减少动态效果)");
  for (const [grow, move] of [["figure-grow-x", "figure-move-x"], ["figure-grow-y", "figure-move-y"], ["figure-arc", "figure-move-arc"]] as const) {
    assert.match(figures, new RegExp(`"[^"]*${move}[^"]*", !grown && "${grow}"`), `${grow} is on the node only until it has grown; ${move} stays`);
  }
  assert.match(figures, /!popped && "figure-pop"/, "a square pops when it lights up, once");
  const css = source("graphics.css");
  for (const [grow, move, property, duration] of [["figure-grow-x", "figure-move-x", "width", "--duration-grow"], ["figure-grow-y", "figure-move-y", "height", "--duration-grow-short"], ["figure-arc", "figure-move-arc", "stroke-dasharray", "--duration-grow-long"]] as const) {
    const growBlock = css.match(new RegExp(`@utility ${grow} \\{([^}]*)\\}`))?.[1] ?? "", moveBlock = css.match(new RegExp(`@utility ${move} \\{([^}]*)\\}`))?.[1] ?? "";
    assert.match(growBlock, new RegExp(`animation: ${grow} var\\(${duration}\\)`), `${grow}: the first appearance grows from zero`);
    assert.doesNotMatch(growBlock, /transition/, `${grow} carries the growth only`);
    assert.match(moveBlock, new RegExp(`^\\s*transition: ${property} var\\(${duration}\\) var\\(--ease-out\\)(, opacity var\\(--duration-grow-long\\) step-start)?;\\s*$`), `${move}: a new reading moves ${property} from the last value, in the same time`);
  }
  assert.match(css, /prefers-reduced-motion: reduce\) \{[^}]*animation: none; \}\s*\.figure-move-x, \.figure-move-y, \.figure-move-arc \{ transition: none; \}/, "减少动态效果 stops both");
  // A reading that changes in the same update that moves its row: the node is settled at the old reading before it gets the new one,
  // or the browser, which has no style to move a moved node from, would put it at the new reading at once.
  assert.match(figures, /useLayoutEffect\(\(\) => \{\s*if \(shown === value\) return;\s*if \(ref\.current\) void getComputedStyle\(ref\.current\)\.opacity;\s*setShown\(value\);/);
  for (const part of ["Stretch", "Column", "Arc"]) assert.match(figures, new RegExp(`function ${part}\\([\\s\\S]*?const shown = useSettled\\(ref, (extent|length)\\);`), `${part} moves this way`);
  // A ring's arc stays in the tree at zero and comes back by moving; taken out, it would come back already at its length.
  assert.match(figures, /\{value !== null && <Arc length=\{clamp\(value\)\} \/>\}/);
  assert.match(css, /\.figure-move-arc\[data-empty\] \{ opacity: 0; transition-timing-function: var\(--ease-out\), step-end; \}/, "an arc of no length hides once it has shrunk, and shows again at once");
  // 减少动态效果: a square that lights up with nothing playing counts as popped, so turning the setting off later starts no pop.
  assert.match(figures, /if \(ref\.current && getComputedStyle\(ref\.current\)\.animationName === "none"\) setPopped\(true\);/);
  // Server-side or static rendering has no effects and no events: the markup carries the reading itself, with the growth class still on.
  assert.match(html(h(Meter, { percent: 43, label: "静态渲染" })), /figure-grow-x[^"]*" style="width:43%"/);
});

test("the drawings' two faces are kept in the repository, recorded with their source and checksums: Barlow for Latin text, the narrow one for dates and counts", () => {
  const tokens = source("tokens.css");
  const system = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  assert.ok(tokens.includes(`--font-sans: "Barlow", ${system};`), "Barlow first, then the system face for Chinese and for everything Barlow does not cover");
  assert.ok(tokens.includes(`--font-numeric: "Barlow Semi Condensed", ${system};`), "the numeric face first, then the same system faces");
  assert.match(source("base.css"), /html \{\s*font-family: var\(--font-sans\);[^}]*font-synthesis: none;/, "the page's text is set in --font-sans, and no weight or slant is faked from a file that is not there");
  const faces = [...tokens.matchAll(/@font-face \{([^}]*)\}/g)].map(match => match[1]!);
  // Every weight the interface sets (--weight-regular, --weight-medium, --weight-strong) has its own upright Barlow file. A slant is never synthesised, so
  // emphasis in reading text has its own italic files, plain and strong. The numeric face is only set upright, in 500 and 600.
  const expected = [["Barlow", "normal", "400", "barlow-latin"], ["Barlow", "normal", "500", "barlow-latin"], ["Barlow", "normal", "600", "barlow-latin"],
    ["Barlow", "italic", "400", "barlow-latin"], ["Barlow", "italic", "600", "barlow-latin"],
    ["Barlow Semi Condensed", "normal", "500", "barlow-semi-condensed-latin"], ["Barlow Semi Condensed", "normal", "600", "barlow-semi-condensed-latin"]] as const;
  assert.equal(faces.length, expected.length);
  for (const weight of ["regular", "medium", "strong"]) {
    const value = tokens.match(new RegExp(`--weight-${weight}: (\\d+);`))?.[1];
    assert.ok(expected.some(([family, style, drawn]) => family === "Barlow" && style === "normal" && drawn === value), `--weight-${weight} (${value}) has an upright Barlow file`);
  }
  const record = readFileSync(join(import.meta.dirname, "../../../apps/workbench/THIRD_PARTY.md"), "utf8");
  for (const [index, [family, style, weight, name]] of expected.entries()) {
    const face = faces[index]!;
    assert.ok(face.includes(`font-family: "${family}";`), `face ${index + 1} is ${family}`);
    assert.ok(face.includes(`font-style: ${style};`), `face ${index + 1} is ${style}`);
    assert.match(face, new RegExp(`font-weight: ${weight};`));
    assert.match(face, /font-display: swap;/, "text shows in the system face until the file arrives");
    assert.match(face, /unicode-range: U\+0000-00FF/, "Latin and digits only, so Chinese falls through to the system face");
    const file = face.match(/src: url\("\.\/(fonts\/[\w.-]+\.woff2)"\) format\("woff2"\)/)?.[1];
    assert.equal(file, `fonts/${name}-${weight}-${style}.woff2`, `${family} ${weight} ${style} names its own local woff2 file, not a remote address`);
    const bytes = readFileSync(join(import.meta.dirname, "../src", file));
    assert.equal(bytes.subarray(0, 4).toString("latin1"), "wOF2");
    assert.ok(record.includes(createHash("sha256").update(bytes).digest("hex")), `${file} is the file recorded in apps/workbench/THIRD_PARTY.md`);
  }
  for (const [name, authors] of [["OFL.txt", /BarlowSemiCondensed-Regular\.ttf/], ["OFL-barlow.txt", /Barlow-Regular\.ttf/]] as const) {
    const licence = readFileSync(join(import.meta.dirname, "../src/fonts", name));
    assert.match(licence.toString("utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);
    assert.match(licence.toString("utf8"), authors, `${name} is the licence of its own family`);
    assert.ok(record.includes(createHash("sha256").update(licence).digest("hex")), `${name} is the licence text recorded`);
  }
  assert.doesNotMatch(tokens + source("graphics.css") + source("base.css") + source("theme.css"), /https?:\/\/|@import url/, "no stylesheet of the design system loads anything from another host");
});
