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
  AgentAvatar, AvatarPlaceholder, Chip, DayBars, Icon, IconTile, Meter, Ring, StackedBar, StatusDot, Steps, TimeAxis, Timeline, UnitGrid,
  avatarRoleGrounds, iconNames, roleToneAt, roleToneFor, roleTones, toneColor,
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
  assert.doesNotMatch(html(h(Icon, { name: "progress" })), /step-spin/);
  assert.match(html(h(Icon, { name: "team", "data-space-icon": "team" } as never)), /data-space-icon="team"/, "extra attributes pass through to the svg");
  assert.ok(iconNames.length >= 50, "the whole canvas set");
});

test("AgentAvatar: the duty in the ground, the layer in the shape, the state in a dot with words", () => {
  const plain = html(h(AgentAvatar, { seed: "agent-a", label: "功能开发" }));
  assert.match(plain, /^<svg[^>]*data-shape="circle"[^>]*role="img" aria-label="功能开发"/, "without a dot it is still the bare svg");
  assert.match(plain, /<clipPath[^>]*><circle cx="20" cy="20" r="20">/);
  // A duty colour replaces the illustration's pastel ground; the shirt is a darker shade of it.
  const toned = html(h(AgentAvatar, { seed: "agent-a", tone: "teal" }));
  assert.match(toned, new RegExp(`</defs><g clip-path="[^"]*"><circle cx="20" cy="20" r="20" fill="${avatarRoleGrounds.teal}"`));
  assert.match(html(h(AgentAvatar, { seed: "agent-a" })), /<\/defs><g clip-path="[^"]*"><circle cx="20" cy="20" r="20" fill="#[0-9a-f]{6}"/, "a round avatar's ground is drawn as before");
  assert.equal(avatarRoleGrounds.ink, "#eceff4");
  const tokens = source("tokens.css"), dark = tokens.slice(tokens.indexOf(':root[data-theme="dark"]'));
  for (const tone of roleTones) assert.match(dark, new RegExp(`--role-${tone}: ${avatarRoleGrounds[tone]};`), `the ${tone} ground is the dark --role-${tone}`);
  assert.match(dark, new RegExp(`--text: ${avatarRoleGrounds.ink};`), "Leader's ground is the dark text colour");
  // System layer: a rounded square.
  const square = html(h(AgentAvatar, { seed: "leader", tone: "ink", shape: "square" }));
  assert.match(square, /data-shape="square"[\s\S]*<clipPath[^>]*><rect width="40" height="40" rx="12.9">/);
  assert.match(square, new RegExp(`<rect width="40" height="40" rx="12.9" fill="${avatarRoleGrounds.ink}"`));
  // The dot: three states, each with its colour and its word; read with the name, or alone when the name is printed beside the avatar.
  for (const [presence, color, word] of [["running", "--running", "运行中"], ["waiting", "--warning", "等你"], ["idle", "--idle", "空闲"]] as const) {
    const named = html(h(AgentAvatar, { seed: "agent-a", presence, label: "功能开发" }));
    assert.match(named, new RegExp(`^<span[^>]*role="img" aria-label="功能开发，${word}"`), presence);
    assert.match(named, new RegExp(`data-presence="${presence}"[^>]*background-color:var\\(${color}\\)`), `${presence} colour`);
    assert.match(named, /<svg[^>]*aria-hidden="true"/, "the picture is inside the named wrapper");
    const unnamed = html(h(AgentAvatar, { seed: "agent-a", presence }));
    assert.doesNotMatch(unnamed, /role="img"/);
    assert.match(unnamed, new RegExp(`<span class="sr-only">${word}</span>`), `${presence} is still said when the name is printed beside`);
  }
  assert.match(html(h(AgentAvatar, { seed: "a", presence: "waiting", presenceLabel: "等你回答", label: "需求" })), /aria-label="需求，等你回答"/);
  // The dot sits at the lower right and its ring takes the colour of the surface behind.
  const onCard = html(h(AgentAvatar, { seed: "a", presence: "running", ground: "card", size: 36 }));
  assert.match(onCard, /--figure-ground:var\(--surface-raised\);width:36px;height:36px/);
  assert.match(onCard, /class="ground-ring absolute -bottom-0.5 -right-0.5 rounded-full" style="width:9px;height:9px/);
  assert.match(html(h(AgentAvatar, { seed: "a", presence: "running" })), /--figure-ground:var\(--surface-sunken\)/, "the rails by default");
});

test("AvatarPlaceholder: an empty seat is a dashed outline with a name, never a face", () => {
  const seat = html(h(AvatarPlaceholder, { label: "复盘，未配置", shape: "square", size: 28, icon: h(Icon, { name: "history" }) }));
  assert.match(seat, /^<span role="img" aria-label="复盘，未配置" data-shape="square"/);
  assert.match(seat, /stroke="var\(--border-strong\)" stroke-width="1.5" stroke-dasharray="4 3"><rect/);
  assert.match(seat, /data-icon="history"/);
  assert.doesNotMatch(seat, /clipPath|fill="#/, "no illustration");
  assert.match(html(h(AvatarPlaceholder, { label: "还没有人承接" })), /<circle cx="20" cy="20" r="19"/);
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
  assert.match(tile, /^<span aria-hidden="true" data-tone="violet" class="[^"]*tone-tile[^"]*rounded-md[^"]*" style="--tone:var\(--role-violet\);width:36px;height:36px">/);
  assert.match(html(h(IconTile, { label: "待我决定", icon: h(Icon, { name: "branch" }) })), /^<span role="img" aria-label="待我决定"/);
});

test("Ring: a share of a whole with its reading in words; no reading is a dashed ring, not 0%", () => {
  const ring = html(h(Ring, { percent: 62, label: "上下文已用 62%" }));
  assert.match(ring, /^<span role="img" aria-label="上下文已用 62%" data-figure="ring"/);
  assert.match(ring, /<svg aria-hidden="true" viewBox="0 0 80 80" width="88" height="88"/);
  assert.match(ring, /<circle cx="40" cy="40" r="32" stroke="var\(--border-strong\)" stroke-width="8"><\/circle>/, "the track");
  assert.match(ring, /pathLength="100" stroke-width="8" stroke-linecap="round" transform="rotate\(-90 40 40\)" class="tone-stroke glow-arc figure-arc" style="stroke-dasharray:62 100"/, "the arc starts at twelve o'clock; its length is a style, so a new reading is a transition from the last one");
  assert.match(ring, /<span aria-hidden="true"[^>]*font-numeric[^>]*style="font-size:22px">62%<\/span>/);
  assert.match(html(h(Ring, { percent: 140, label: "超出" })), /stroke-dasharray:100 100/, "clamped to a full ring");
  assert.equal(count(html(h(Ring, { percent: 0, label: "还没用" })), /figure-arc/g), 0, "zero draws the track alone");
  const none = html(h(Ring, { percent: null, label: "上下文用量还没有读到" }));
  assert.match(none, /aria-label="上下文用量还没有读到"/);
  assert.match(none, /stroke-width="2" stroke-dasharray="4 4"/);
  assert.match(none, />—<\/span>/);
  assert.doesNotMatch(none, /0%|figure-arc/);
  assert.match(html(h(Ring, { percent: 50, label: "一半", size: 56 }, "3/6")), /style="font-size:14px">3\/6</, "the middle can be given, and scales with the ring");
});

test("Meter and DayBars: usage against a limit and across the last days, today lit", () => {
  const meter = html(h(Meter, { percent: 43, label: "用了今天上限的 43%" }));
  assert.match(meter, /^<span role="img" aria-label="用了今天上限的 43%" data-figure="meter" style="--tone:var\(--role-blue\)" class="[^"]*h-2[^"]*bg-line-strong[^"]*">/);
  assert.match(meter, /<span class="tone-fill figure-grow-x block h-full rounded-full" style="width:43%"><\/span>/);
  assert.match(html(h(Meter, { percent: 20, label: "细", thin: true })), /h-1\.5/);
  const none = html(h(Meter, { percent: null, label: "用量还没有读到" }));
  assert.match(none, /border-dashed/);
  assert.doesNotMatch(none, /tone-fill|bg-line-strong/, "no reading is an empty dashed track, not a zero-length bar");
  const bars = html(h(DayBars, { values: [35, 58, 46, 88, 70, 30, 44], label: "最近 7 天的用量，今天在最右" }));
  assert.match(bars, /^<span role="img" aria-label="最近 7 天的用量，今天在最右" data-figure="day-bars"/);
  assert.equal(count(bars, /figure-grow-y/g), 7);
  assert.equal(count(bars, /data-now=""/g), 1);
  assert.match(bars, /<span data-now="" class="[^"]*tone-fill glow-now[^"]*" style="height:50%;animation-delay:180ms"><\/span><\/span>$/, "the last column is today: lit, and half of the tallest");
  assert.match(bars, /style="height:100%;animation-delay:90ms"/, "the tallest column fills the height; columns start 30ms apart");
  assert.equal(count(html(h(DayBars, { values: [1, 2], current: null, label: "两天" })), /data-now/g), 0);
  assert.match(html(h(DayBars, { values: [50], max: 200, label: "对着上限" })), /height:25%/);
  assert.match(html(h(DayBars, { values: [0, 0], label: "没有用量" })), /height:0%/, "all zero is flat, not a division by zero");
});

test("StackedBar and UnitGrid: a total split between several, and a count of few", () => {
  const states = html(h(StackedBar, { label: "9 个智能体：4 个运行中，1 个等你，4 个空闲", legend: true,
    segments: [{ value: 4, tone: "running", label: "运行中" }, { value: 1, tone: "waiting", label: "等你" }, { value: 4, tone: "idle", label: "空闲" }] }));
  assert.match(states, /<span role="img" aria-label="9 个智能体：4 个运行中，1 个等你，4 个空闲" class="[^"]*h-3 gap-0\.5[^"]*">/);
  assert.match(states, /data-tone="running" class="figure-grow-x tone-fill" style="--tone:var\(--running\);width:44\.4444[0-9]*%"/);
  assert.match(states, /<b class="[^"]*font-numeric[^"]*">4<\/b>运行中/, "the legend prints each number and name");
  const partial = html(h(StackedBar, { label: "用了 39%", total: 800, segments: [{ value: 86, tone: "blue" }, { value: 0, tone: "sky" }, { value: 64, tone: "violet" }] }));
  assert.match(partial, /width:10\.75%/, "against the limit, so the unused part of the track stays empty");
  assert.equal(count(partial, /figure-grow-x/g), 2, "a segment of zero is not drawn");
  assert.doesNotMatch(partial, /<b/, "no legend unless asked");
  const span = html(h(StackedBar, { thin: true, label: "试行从 11-09 开始，回看日 11-23 已过 5 天", segments: [{ value: 14, tone: "idle" }, { value: 5, tone: "waiting", overdue: true }] }));
  assert.match(span, /class="[^"]*h-2"/);
  assert.match(span, /data-tone="overdue" class="figure-grow-x overdue-bar"/, "the stretch past the date is stripes");
  assert.match(html(h(StackedBar, { label: "没有", segments: [] })), /<span role="img" aria-label="没有" class="[^"]*"><\/span>/, "nothing to split is an empty track");

  const units = html(h(UnitGrid, { total: 24, filled: 6, label: "24 项未关闭任务里 6 项在推进" }));
  assert.match(units, /^<span role="img" aria-label="24 项未关闭任务里 6 项在推进" data-figure="unit-grid" class="[^"]*" style="--tone:var\(--role-blue\);grid-template-columns:repeat\(12, 8px\)">/);
  assert.equal(count(units, /<span[^>]*style="width:8px;height:8px"/g), 24);
  assert.equal(count(units, /data-lit=""/g), 6);
  assert.equal(count(units, /tone-fill glow-unit/g), 6);
  const overdue = html(h(UnitGrid, { total: 9, filled: 7, overdue: true, label: "9 个职责里 7 个已过回看日" }));
  assert.match(overdue, /repeat\(9, 8px\)/, "fewer than twelve sit in one row");
  assert.equal(count(overdue, /overdue-unit/g), 7);
  assert.doesNotMatch(overdue, /tone-fill/);
  assert.equal(count(html(h(UnitGrid, { total: 3, filled: 9, label: "多于总数" })), /data-lit/g), 3, "never more lit than there are");
  assert.equal(count(html(h(UnitGrid, { total: 5000, filled: 0, label: "太多" })), /width:8px/g), 144, "a count this large is not for squares; the grid stops at 144");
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
});

test("TimeAxis: dates placed against today; the current one glows; the figure is described in words", () => {
  const marks = [{ at: 4, label: "12-02", current: true }, { at: 9, label: "12-07" }, { at: 11, label: "12-09", tone: "waiting" as const }, { at: 18, label: "12-16" }];
  const axis = html(h(TimeAxis, { start: 0, end: 18, today: 0, marks, label: "时间线：今天 11-28，四个里程碑" }));
  assert.match(axis, /^<div role="img" aria-label="时间线：今天 11-28，四个里程碑" data-figure="time-axis"/);
  assert.match(axis, /<span data-mark="today" class="[^"]*" style="left:0%"><span class="[^"]*">今天<\/span><span class="rotate-45[^"]*bg-foreground/, "today is a diamond in the text colour");
  assert.match(axis, /data-mark="current" style="--tone:var\(--role-blue\);left:22\.2222[0-9]*%"/);
  assert.match(axis, /data-mark="date" style="--tone:var\(--warning\);left:61\.1111[0-9]*%"/);
  assert.match(axis, /left:100%/);
  assert.equal(count(axis, /glow-current/g), 1);
  assert.equal(count(html(h(TimeAxis, { start: 0, end: 18, marks, label: "没有今天" })), /data-mark="today"/g), 0);
  assert.match(html(h(TimeAxis, { start: 0, end: 18, today: 40, todayLabel: "现在", marks: [], label: "今天在右端之外" })), /style="left:100%"><span class="[^"]*">现在</, "a date off the axis stops at its end");
  const compact = html(h(TimeAxis, { compact: true, start: 0, end: 18, today: 0, label: "窄屏", marks: [{ at: 9, label: "12-07", hideLabel: true }] }));
  assert.match(compact, /h-10/);
  assert.match(compact, /<span class="[^"]*invisible">12-07<\/span>/, "a hidden date keeps its dot on the line");
  assert.match(html(h(TimeAxis, { start: 5, end: 5, marks: [{ at: 5, label: "同一天" }], label: "零跨度" })), /left:0%/, "no span is not a division by zero");
});

test("Timeline: who did what in order; the event in progress is the one mark that turns", () => {
  const list = html(h(Timeline, { label: "进展", items: [
    { avatar: h(AgentAvatar, { seed: "leader", tone: "ink", shape: "square", size: 24 }), title: "Leader 把这项任务交给功能开发", meta: "09:12" },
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

test("the graphic components write no colour, size or radius of their own", () => {
  for (const file of ["components/icon.tsx", "components/chip.tsx", "components/figures.tsx", "components/progress.tsx", "lib/tone.ts", "graphics.css"]) {
    assert.doesNotMatch(source(file), /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${file} hard-codes a colour`);
  }
  for (const file of ["components/chip.tsx", "components/figures.tsx", "components/progress.tsx"]) {
    assert.doesNotMatch(source(file), /animate-(spin|pulse|ping|bounce)/, `${file} uses only the motion in graphics.css`);
  }
});

test("a figure grows from zero once, then moves from its last reading to the new one: the moving part is never remounted", () => {
  const figures = source("components/figures.tsx");
  assert.doesNotMatch(figures, /revision|replay/, "nothing restarts the growth on a re-read");
  const keys = [...figures.matchAll(/key=\{([^}]*)\}/g)].map(match => match[1]);
  assert.ok(keys.length >= 4);
  for (const key of keys) assert.equal(key, "index", "a part keeps its place by position, whatever it reads");
  const css = source("graphics.css");
  for (const [utility, property, duration] of [["figure-grow-x", "width", "--duration-grow"], ["figure-grow-y", "height", "--duration-grow-short"], ["figure-arc", "stroke-dasharray", "--duration-grow-long"]] as const) {
    const block = css.match(new RegExp(`@utility ${utility} \\{([^}]*)\\}`))?.[1] ?? "";
    assert.match(block, new RegExp(`animation: ${utility} var\\(${duration}\\)`), `${utility}: the first appearance grows from zero`);
    assert.match(block, new RegExp(`transition: ${property} var\\(${duration}\\) var\\(--ease-out\\)`), `${utility}: a new reading moves ${property} from the last value, in the same time`);
  }
  assert.match(css, /prefers-reduced-motion: reduce\) \{[^}]*animation: none; transition: none;/, "减少动态效果 stops both");
});

test("dates and counts use the narrow numeric face: two weights kept in the repository, recorded with their source and checksums", () => {
  const tokens = source("tokens.css");
  assert.match(tokens, /--font-numeric: "Barlow Semi Condensed", -apple-system/, "the numeric face first, then the system face for everything it does not cover");
  const faces = [...tokens.matchAll(/@font-face \{([^}]*)\}/g)].map(match => match[1]!);
  assert.equal(faces.length, 2);
  const record = readFileSync(join(import.meta.dirname, "../../../apps/workbench/THIRD_PARTY.md"), "utf8");
  for (const [index, weight] of ["500", "600"].entries()) {
    const face = faces[index]!;
    assert.match(face, /font-family: "Barlow Semi Condensed"/);
    assert.match(face, new RegExp(`font-weight: ${weight};`));
    assert.match(face, /font-display: swap;/, "text shows in the system face until the file arrives");
    assert.match(face, /unicode-range: U\+0000-00FF/, "Latin and digits only, so Chinese falls through to the system face");
    const file = face.match(/src: url\("\.\/(fonts\/[\w.-]+\.woff2)"\) format\("woff2"\)/)?.[1];
    assert.ok(file, `weight ${weight} names a local woff2 file, not a remote address`);
    const bytes = readFileSync(join(import.meta.dirname, "../src", file));
    assert.equal(bytes.subarray(0, 4).toString("latin1"), "wOF2");
    assert.ok(record.includes(createHash("sha256").update(bytes).digest("hex")), `${file} is the file recorded in apps/workbench/THIRD_PARTY.md`);
  }
  const licence = readFileSync(join(import.meta.dirname, "../src/fonts/OFL.txt"));
  assert.match(licence.toString("utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.ok(record.includes(createHash("sha256").update(licence).digest("hex")), "the licence text is the one recorded");
  assert.doesNotMatch(tokens + source("graphics.css") + source("base.css") + source("theme.css"), /https?:\/\/|@import url/, "no stylesheet of the design system loads anything from another host");
});
