// Renders @evoloop/ui components to static markup and checks the rules in docs/frontend/components.md and foundations.md.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentAvatar, AgentMark, Badge, Button, Checkbox, ConfirmDialog, CountDot, EmptyState, ErrorState, Field, IconButton, Input, ListRow, LoadingState, Logo,
  Notice, PersonAvatar, RadioGroup, RadioGroupItem, Segmented, SegmentedItem, Select, StatusTag, Tabs, TabsList, TabsTrigger, UnknownState, agentMarkColors, cardSurface,
  buttonVariants, cn, fieldControl, plainPrimaryButton, railGroupTitle, type StatusTone,
} from "../src/index.ts";

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

test("Button defaults to a secondary, typed button and renders the primary variant in brand (DEC-051)", () => {
  const secondary = html(h(Button, null, "退回返工"));
  assert.match(secondary, /^<button type="button"/);
  assert.match(secondary, /bg-brand-soft/); assert.match(secondary, /hover:bg-brand-soft-hover/); assert.doesNotMatch(secondary, /bg-field|(?:hover|active):opacity/);
  const primary = html(h(Button, { variant: "primary" }, "通过验收"));
  assert.match(primary, /bg-brand/); assert.match(primary, /text-on-brand/); assert.match(primary, /hover:bg-brand-hover/); assert.match(primary, /active:bg-brand-pressed/); assert.doesNotMatch(primary, /bg-foreground|hover:opacity/);
  assert.match(primary, /text-small/);
});

test("link, row and tab buttons keep the button element and carry no pill size of their own", () => {
  const link = html(h(Button, { variant: "link", disabled: true }, "重试"));
  assert.match(link, /^<button type="button"[^>]*disabled=""/);
  assert.match(link, /text-primary/);
  assert.match(link, /hover:underline/);
  assert.doesNotMatch(link, /\bh-9\b|\bpx-4\b|text-small|rounded-full/, "a link is sized by the text around it");
  const row = html(h(Button, { variant: "row", "aria-pressed": true }, "阶段一"));
  assert.match(row, /aria-pressed="true"/);
  assert.match(row, /selected-mark/, "the chosen row is a neutral fill with heavier text, from one utility"); assert.doesNotMatch(row, /accent-strong|inset/);
  assert.match(row, /w-full/);
  assert.match(row, /justify-start/);
  const tab = html(h(Button, { variant: "tab", role: "tab", "aria-selected": true }, "信息"));
  assert.match(tab, /role="tab"/);
  assert.match(tab, /aria-selected="true"/);
  assert.match(tab, /selected-mark/); assert.doesNotMatch(tab, /accent-strong|color-mix|inset/, "a selected tab has no outline");
  assert.match(html(h(Button, { variant: "link", size: "compact" }, "加载更多")), /h-\(--control-height-compact\)/, "a size given still applies");
});

test("IconButton always carries a readable name", () => {
  const markup = html(h(IconButton, { label: "设置", icon: h("svg") }));
  assert.match(markup, /aria-label="设置"/);
  assert.match(markup, /title="设置"/);
});

test("a default button is the drawings' page-header button: 38px, 14px at 600, 14px in at the sides (16 for the primary), a 16px icon", () => {
  const classes = (markup: string) => /class="([^"]*)"/.exec(markup)![1]!.replace(/&amp;/g, "&").split(" ");
  const secondary = classes(html(h(Button, {}, "重新读取")));
  for (const part of ["h-[38px]", "px-3.5", "text-small", "font-semibold", "[&_svg]:size-4", "gap-2"]) assert.ok(secondary.includes(part), `secondary: ${part}`);
  assert.ok(!secondary.includes("font-medium"), "600, not 500");
  const primary = classes(html(h(Button, { variant: "primary" }, "新建任务")));
  for (const part of ["h-[38px]", "px-4", "font-semibold"]) assert.ok(primary.includes(part), `primary: ${part}`);
  assert.ok(!primary.includes("px-3.5"), "the primary is 16px in at the sides");
  // A ghost button stays at 500, a step below the secondary and the primary (600).
  const ghost = classes(html(h(Button, { variant: "ghost" }, "取消")));
  assert.ok(ghost.includes("font-medium") && !ghost.includes("font-semibold"), "ghost: 500");
  // The first load's plain string (sign-in page, a stopped page) is the primary Button, class for class.
  const iconOnly = (name: string) => name === "gap-2" || name.startsWith("[&_svg]:");
  assert.deepEqual(new Set(plainPrimaryButton.split(" ")), new Set(cn(buttonVariants({ variant: "primary" })).split(" ").filter(name => !iconOnly(name))),
    "plainPrimaryButton is Button's primary less the classes for an icon (its buttons are text only)");
  const compact = classes(html(h(Button, { size: "compact" }, "重试")));
  assert.ok(compact.includes("h-(--control-height-compact)") && !compact.includes("h-[38px]"), "compact buttons keep their size");
});

test("an icon button is 36px with a 20px icon as drawn (compact 32 and 16), and its hit area is the square it draws (inventory B28)", () => {
  const plain = html(h(IconButton, { label: "设置", icon: h("svg") }));
  assert.match(plain, /class="[^"]*\bsize-9\b[^"]*\[&amp;_svg\]:size-5\b/);
  assert.match(html(h(IconButton, { label: "设置", icon: h("svg"), compact: true })), /\bsize-8\b[^"]*\[&amp;_svg\]:size-4\b/);
  // No invisible extension: it covered the button beside it (checked over the built pages in shell-frame-ci-browser).
  assert.doesNotMatch(plain, /after:/);
  assert.match(html(h(IconButton, { label: "固定", icon: h("svg"), className: "absolute right-2" })), /class="[^"]*\babsolute\b/, "a button placed by its page keeps its own position");
});

test("cn keeps every theme type size beside a colour, and a later radius or shadow of the theme replaces an earlier one", () => {
  // Read from theme.css, so a size added there and not to cn's font-size group fails here (a text-figure merged away as a colour fell back to 14px).
  const theme = readFileSync(join(import.meta.dirname, "../src/theme.css"), "utf8");
  const names = (prefix: string) => [...theme.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+):`, "g"))].map(match => match[1]!);
  const sizes = names("text");
  for (const expected of ["figure", "display", "figure-large", "date", "tab"]) assert.ok(sizes.includes(expected), `theme has text-${expected}`);
  for (const size of sizes) assert.equal(cn(`text-${size}`, "text-warning"), `text-${size} text-warning`, `text-${size} is a size, not a colour`);
  for (const size of sizes) assert.equal(cn("text-small", `text-${size}`), `text-${size}`, `text-${size} replaces another size`);
  for (const radius of names("radius")) assert.equal(cn(`rounded-${radius}`, "rounded-full"), "rounded-full", `rounded-${radius} is a radius`);
  for (const shadow of names("shadow")) assert.equal(cn(`shadow-${shadow}`, "shadow-none"), "shadow-none", `shadow-${shadow} is a shadow`);
  // The two type sizes and the row radius the other packages write by name.
  const tokens = readFileSync(join(import.meta.dirname, "../src/tokens.css"), "utf8");
  assert.match(tokens, /--font-figure-large: 26px;/);
  assert.match(tokens, /--font-date: 18px;/);
  assert.match(tokens, /--radius-row: 12px;/);
  assert.match(tokens, /--radius-segmented: var\(--radius-row\);/, "a segmented track has the row's 12px");
});

test("a secondary button carries its own line and top light; the light is dark-only (inventory A-shell, drawings' .btn)", () => {
  assert.match(html(h(Button, {}, "重新读取")), /class="[^"]*\bshadow-button\b/);
  const tokens = readFileSync(join(import.meta.dirname, "../src/tokens.css"), "utf8");
  const darkAt = tokens.indexOf(':root[data-theme="dark"]');
  for (const name of ["highlight-card", "highlight-button", "highlight-chosen"]) {
    assert.match(tokens.slice(0, darkAt), new RegExp(`--${name}: 0 0 #0000;`), `${name} draws nothing in light, so a light card has no bright edge`);
    assert.match(tokens.slice(darkAt), new RegExp(`--${name}: inset 0 1px 0 rgb\\(255 255 255 / [456]%\\);`), `${name} in dark`);
  }
  for (const part of ["px-2.5", "pt-2.5", "pb-0.5", "text-caption", "text-muted-foreground"]) assert.ok(railGroupTitle.split(" ").includes(part), `railGroupTitle: ${part}`);
  // The classes take those lights and nothing else, so what is empty in light stays empty in the class (no bright edge on a light card).
  const theme = readFileSync(join(import.meta.dirname, "../src/theme.css"), "utf8");
  assert.match(theme, /--shadow-card: var\(--highlight-card\);/);
  assert.match(theme, /--shadow-chosen: var\(--highlight-chosen\);/);
  assert.match(theme, /--shadow-button: var\(--elevation-button\);/);
  assert.match(tokens, /--elevation-button: inset 0 0 0 1px var\(--border-strong\), var\(--highlight-button\);/, "the button's light is --highlight-button beside its line");
  assert.match(theme, /--shadow-menu: var\(--elevation-menu\);/);
  assert.match(tokens, /--elevation-menu: var\(--shadow-overlay\), var\(--highlight-top\);/);
  assert.match(tokens.slice(0, darkAt), /--highlight-top: 0 0 #0000;/, "the menu's light is empty in light too");
});

test("a card and a segmented control are drawn as the drawings' .box and .seg (audit 〇-4, 五-2)", () => {
  for (const name of ["rounded-lg", "border", "border-border", "bg-raised", "shadow-card"]) assert.ok(cardSurface.split(" ").includes(name), name);
  assert.equal(cn(cardSurface, "rounded-xl"), "border border-border bg-raised shadow-card rounded-xl", "a page can still widen the corner");
  assert.equal(cn("shadow-card", "shadow-chosen"), "shadow-chosen", "the two highlights replace each other");
  const track = html(h(Segmented, { role: "tablist", "aria-label": "视图" }, h(SegmentedItem, { role: "tab", selected: true }, "安排"), h(SegmentedItem, { role: "tab", selected: false }, "动态")));
  const root = /^<div [^>]*>/.exec(track)![0];
  for (const part of ['role="tablist"', 'aria-label="视图"', "rounded-seg ", "p-1", "bg-raised"]) assert.ok(root.includes(part), `track: ${part}`);
  const buttons = [...track.matchAll(/<button [^>]*>/g)].map(match => match[0]);
  for (const part of ['role="tab"', 'aria-selected="true"', "rounded-seg-item", "bg-chosen", "shadow-chosen", "font-semibold"]) assert.ok(buttons[0]!.includes(part), `chosen: ${part}`);
  assert.ok(buttons[1]!.includes('aria-selected="false"') && !buttons[1]!.includes("bg-chosen") && buttons[1]!.includes("text-text-secondary"), "the other segment is plain");
  assert.match(html(h(Segmented, { ground: "card" })), /\bbg-background\b/, "inside a card or a menu the track is the panel colour");
  // As wide as its segments (the drawings' inline grid), scrolling sideways when they do not fit, segments never squeezed (found when package 1 was accepted).
  for (const part of ["inline-flex", "max-w-full", "overflow-x-auto", "[scrollbar-width:none]", "[&amp;::-webkit-scrollbar]:hidden"]) assert.ok(root.includes(part), `track: ${part}`);
  assert.ok(buttons.every(button => button.includes("shrink-0") && button.includes("whitespace-nowrap")), "a segment keeps its width and its words");
  const filled = html(h(Segmented, { fill: true }));
  assert.match(filled, /\bgrid\b[^"]*\bw-full\b[^"]*\bauto-cols-fr\b/, "fill: the whole width in equal segments");
  assert.doesNotMatch(filled, /inline-flex/);
  assert.match(html(h(SegmentedItem, { selected: true }, "全部")), /aria-pressed="true"/);
  const tabs = html(h(Tabs, { value: "a" }, h(TabsList, { "aria-label": "页签" }, h(TabsTrigger, { value: "a" }, "动态"), h(TabsTrigger, { value: "b" }, "资料库"))));
  assert.match(tabs, /role="tablist"[^>]*class="[^"]*\brounded-seg\b/);
  assert.match(tabs, /data-state="active"[^>]*class="[^"]*data-\[state=active\]:bg-chosen[^"]*data-\[state=active\]:shadow-chosen/);
});

test("Field links the label, hint and error to its control", () => {
  const markup = html(h(Field, { label: "完成条件", hint: "写清做到什么程度算完", error: "还没写完成条件", children: props => h(Input, props) }));
  const id = markup.match(/<label for="([^"]+)"/)?.[1];
  assert.ok(id, "label has a for attribute");
  assert.match(markup, new RegExp(`<input[^>]*id="${id}"`));
  assert.match(markup, new RegExp(`aria-describedby="${id}-hint ${id}-error"`));
  assert.match(markup, /aria-invalid="true"/);
});

test("StatusTag shows text for every tone, and an icon for every tone that the status table gives one", () => {
  const withIcon: StatusTone[] = ["progress", "done", "waiting", "blocked", "unknown"];
  for (const tone of ["progress", "done", "waiting", "blocked", "idle", "unknown", "history"] as StatusTone[]) {
    const markup = html(h(StatusTag, { tone, label: "状态" }));
    assert.match(markup, />状态</, `${tone} renders its label`);
    assert.equal(markup.includes("<svg"), withIcon.includes(tone), `${tone} icon`);
  }
  // The marks are the canvas's icons with the 2.4 line of its small status marks; only the one in progress turns.
  const icons = (["progress", "done", "waiting", "blocked", "unknown"] as const).map(tone => html(h(StatusTag, { tone, label: "状态" })).match(/data-icon="([a-z-]+)"/)?.[1]);
  assert.deepEqual(icons, ["progress", "check", "clock", "warning", "help"]);
  assert.match(html(h(StatusTag, { tone: "progress", label: "运行中" })), /width="12" height="12" data-icon="progress"[^>]*stroke-width="2.4"[^>]*class="shrink-0 step-spin text-running"/);
  assert.doesNotMatch(html(h(StatusTag, { tone: "waiting", label: "等你" })), /step-spin|lucide/);
  assert.match(html(h(StatusTag, { tone: "blocked", label: "受阻", detail: "依据待复核" })), /受阻 · 依据待复核/);
});

test("counts are neutral and hidden at zero; a count that cannot be checked says so instead of a number", () => {
  assert.doesNotMatch(html(h(Badge, null, 8)), /bg-field|rounded/, "a badge is plain text, not a box");
  assert.equal(html(h(CountDot, { count: 0 })), "");
  assert.match(html(h(CountDot, { count: 120 })), />99\+</);
  const unknown = html(h(CountDot, { count: null }));
  assert.match(unknown, /title="数目待核对"/);
  assert.match(unknown, /<span aria-hidden="true">\?<\/span><span class="sr-only">数目待核对<\/span>/);
  assert.match(unknown, /text-muted-foreground/);
  assert.doesNotMatch(unknown, /bg-brand|>\d/, "no number while the count is unknown");
});

test("Checkbox and RadioGroup are checkbox and radio roles, checked in the accent colour, and keep form values", () => {
  const box = html(h("form", null, h("label", null, h(Checkbox, { checked: true, name: "columns", value: "owner" }), "承接")));
  assert.match(box, /<button type="button" role="checkbox" aria-checked="true"[^>]*data-state="checked"/);
  assert.match(box, /data-\[state=checked\]:bg-primary/);
  assert.match(box, /<input type="checkbox" aria-hidden="true"[^>]*name="columns"[^>]*value="owner"/, "inside a form the value is still submitted");
  assert.match(html(h(Checkbox, { checked: false, disabled: true })), /aria-checked="false"[^>]*disabled=""/);
  const group = html(h(RadioGroup, { "aria-label": "用哪一版", value: "mine" },
    h("label", null, h(RadioGroupItem, { value: "latest" }), "用最新内容"), h("label", null, h(RadioGroupItem, { value: "mine" }), "用我的版本")));
  assert.match(group, /role="radiogroup"[^>]*aria-label="用哪一版"/);
  assert.match(group, /role="radio" aria-checked="false"[^>]*value="latest"/);
  assert.match(group, /role="radio" aria-checked="true"[^>]*value="mine"/);
  assert.match(group, /rounded-full/);
});

test("ConfirmDialog renders nothing while closed", () => {
  assert.equal(html(h(ConfirmDialog, { open: false, title: "离开当前项目？", confirmLabel: "离开", onConfirm: () => undefined, onCancel: () => undefined })), "");
});

test("notices announce errors and state changes differently", () => {
  assert.match(html(h(Notice, { tone: "error", title: "发送失败" })), /role="alert"/);
  assert.match(html(h(Notice, { title: "有新版" })), /role="status"/);
});

test("state components say why and what next", () => {
  assert.match(html(h(EmptyState, { title: "还没有任务", reason: "总图还没有拆出任务" })), /总图还没有拆出任务/);
  assert.match(html(h(LoadingState, null)), /aria-busy="true"/);
  const error = html(h(ErrorState, { title: "没有读到", happened: "服务没有响应。", previousContentKept: true, next: "稍后自动重读。", diagnostics: "503" }));
  assert.match(error, /下面仍是上次读到的内容/);
  assert.match(error, /<details/);
  assert.match(html(h(UnknownState, { title: "结果未知", lastKnown: "已提交", reason: "机器离线" })), /最后已知：已提交/);
});

test("ListRow is a link, a button or static, and marks the selected row", () => {
  assert.match(html(h(ListRow, { title: "任务", href: "#/t", selected: true })), /^<a href="#\/t" aria-current="page"/);
  assert.match(html(h(ListRow, { title: "任务", onSelect: () => undefined, selected: true })), /^<button type="button" aria-current="true"/);
  assert.match(html(h(ListRow, { title: "任务", meta: "说明" })), /text-small[^"]*text-foreground|text-foreground[^"]*text-small/);
  assert.match(html(h(ListRow, { title: "任务" })), /^<div/);
});

test("avatars draw from the record they are given, and the saved marks never use green", () => {
  // The same duty, the same drawing: an avatar has no randomness of its own (no seed), so two agents of one duty look alike but for the name.
  assert.equal(html(h(AgentAvatar, { glyph: "code", tone: "blue", label: "甲" })).replace("甲", ""), html(h(AgentAvatar, { glyph: "code", tone: "blue", label: "乙" })).replace("乙", ""));
  for (const colour of Object.values(agentMarkColors)) {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map(index => Number.parseInt(colour.slice(index, index + 2), 16));
    assert.ok(!(g > r + 8 && g > b + 8), `${colour} leans green`);
  }
  const markup = html(h(AgentAvatar, { glyph: "code", tone: "blue", label: "功能开发" }));
  assert.match(markup, /role="img" aria-label="功能开发"/);
  assert.match(html(h(AgentAvatar, { glyph: "code" })), /aria-hidden="true"/);
  assert.match(html(h(PersonAvatar, { name: "zuhriddin" })), />Z</);
  assert.match(html(h(PersonAvatar, { name: "zuhriddin", self: true })), />你</, "the reader is 你, whatever the account is called");
  const mark = html(h(AgentMark, { color: "teal", icon: "◆", label: "测试的标识：青蓝色、菱形" }));
  assert.match(mark, /role="img" aria-label="测试的标识：青蓝色、菱形"/);
  assert.match(mark, /data-mark-color="teal"/);
});

test("the logo is a white visor with two eyes on a full rounded square, in its own tokens; at 24px and below the visor is larger and the eyes have no light in them", () => {
  const visor = "M20 20.5c6.1 0 8.9 4.5 12 4.5s5.9-4.5 12-4.5c6.4 0 11 4.9 11 11.5S50.4 43.5 44 43.5c-6.1 0-8.9-4.5-12-4.5s-5.9 4.5-12 4.5C13.6 43.5 9 38.6 9 32s4.6-11.5 11-11.5Z";
  const larger = 'transform="translate(32 32) scale(1.14) translate(-32 -32)"', circles = (markup: string) => markup.match(/<circle /g)?.length;
  const rail = html(h(Logo, {})), small = html(h(Logo, { size: 24 }));
  assert.match(rail, /^<svg width="34" height="34" viewBox="0 0 64 64"/, "34px by default, on the drawing's 64 grid");
  for (const [name, markup] of [["34px", rail], ["24px", small]] as const) {
    const [, id, square] = /<linearGradient id="([^"]+)"[\s\S]*(<rect [^>]*>)/.exec(markup)!;
    assert.equal(square, `<rect width="64" height="64" rx="15" fill="url(#${id})">`, `${name}: the square fills the whole box, with its own gradient`);
    assert.deepEqual([...markup.matchAll(/stop-color="([^"]+)"/g)].map(match => match[1]), ["var(--logo-top)", "var(--logo)"], `${name}: light at the top, deep at the bottom`);
    assert.ok(markup.includes(`<path d="${visor}" fill="var(--on-logo)">`), `${name}: the white visor`);
    assert.match(markup, /fill="var\(--logo-eye\)"/, `${name}: the eyes' own colour`);
  }
  assert.ok(!rail.includes(larger) && small.includes(larger) && html(h(Logo, { size: 16 })).includes(larger) && !html(h(Logo, { size: 25 })).includes(larger), "drawn larger at 24px and below only");
  assert.deepEqual([circles(rail), circles(small)], [4, 2], "two eyes, each with a light above 24px");
  // Two marks on one page: each has its own gradient, by a name `url(#…)` can hold.
  const ids = [...html(h("div", null, h(Logo, {}), h(Logo, {}), h(Logo, { size: 16 }))).matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1]!);
  assert.equal(new Set(ids).size, 3, `three marks, three gradients (${ids})`);
  for (const id of ids) assert.match(id, /^[A-Za-z][\w-]*$/, "a name that needs no escaping");

  // The files for other places (the favicon among them) carry the same drawing, in the colours of the tokens; the mark looks the same in both themes.
  const file = (name: string) => readFileSync(join(import.meta.dirname, "../src", name), "utf8");
  const tokens = readFileSync(join(import.meta.dirname, "../src/tokens.css"), "utf8"), darkAt = tokens.indexOf(':root[data-theme="dark"]');
  const colours = [tokens.slice(0, darkAt), tokens.slice(darkAt)].map(theme => ["logo-top", "logo", "on-logo", "logo-eye"].map(name => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i").exec(theme)![1]!));
  assert.deepEqual(colours[1], colours[0], "one mark in both themes");
  const [top, deep, , eye] = colours[0]!;
  for (const name of ["logo.svg", "logo-dark.svg", "logo-small.svg"]) {
    const drawn = file(name);
    assert.match(drawn, /^<svg [^>]*viewBox="0 0 64 64" width="(36|16)" height="\1" role="img" aria-label="evoLoop">[\s\S]*<rect width="64" height="64" rx="15" fill="url\(#[\w-]+\)"\/>/, name);
    assert.ok(drawn.includes(`d="${visor}" fill="#fff"`), `${name} has the visor`);
    assert.deepEqual([...drawn.matchAll(/stop-color="([^"]+)"/g)].map(match => match[1]), [top, deep], `${name} has the tokens' blues`);
    assert.ok(drawn.includes(`<g fill="${eye}">`), `${name} has the tokens' eyes`);
    assert.deepEqual([drawn.includes(larger), circles(drawn)], name === "logo-small.svg" ? [true, 2] : [false, 4], `${name} is drawn as the component draws that size`);
  }
  assert.equal(file("logo-dark.svg"), file("logo.svg"), "the mark for dark pages is the same one");
  assert.equal(readFileSync(join(import.meta.dirname, "../../../apps/workbench/public/favicon.svg"), "utf8").replace(/^<!--.*-->\n/, "").replace(/ width="16" height="16"/, ""),
    file("logo-small.svg").replace(/ width="16" height="16"/, ""), "the favicon is logo-small.svg");
});

test("Select's className reaches the outer wrapper only; selectClassName reaches the control itself, additively", () => {
  const plain = html(h(Select, { "aria-label": "筛选" }, h("option", { value: "" }, "全部")));
  const plainControl = /<select[^>]*class="([^"]*)"/.exec(plain)![1]!;
  assert.equal(plainControl, cn(fieldControl, "cursor-pointer appearance-none pr-8", "h-9"),
    "omitting selectClassName keeps the original class string assembled from the shared field style");
  const compact = html(h(Select, { "aria-label": "筛选", compact: true }));
  assert.equal(/<select[^>]*class="([^"]*)"/.exec(compact)![1], cn(fieldControl, "cursor-pointer appearance-none pr-8", "h-8 text-label"));

  const wrapped = html(h(Select, { "aria-label": "筛选", className: "mx-4" }, h("option", { value: "" }, "全部")));
  assert.match(wrapped, /^<span class="relative inline-flex min-w-0 mx-4">/, "className lands on the wrapper");
  assert.doesNotMatch(/<select[^>]*class="([^"]*)"/.exec(wrapped)![1]!, /\bmx-4\b/, "not on the control");

  // The milestone filter's own look (画稿 WorkE): a 1px line and the card's own background, not the field's.
  const styled = html(h(Select, { "aria-label": "里程碑筛选", selectClassName: "border border-line-strong bg-raised" },
    h("option", { value: "" }, "全部里程碑")));
  const control = /<select[^>]*class="([^"]*)"/.exec(styled)![1]!;
  assert.match(control, /\bborder-line-strong\b/); assert.match(control, /\bbg-raised\b/);
  assert.doesNotMatch(control, /\bbg-field\b/, "tailwind-merge drops the conflicting defaults, not just appends alongside them");
  assert.doesNotMatch(/^<span class="([^"]*)"/.exec(styled)![1]!, /\bborder-line-strong\b|\bbg-raised\b/, "selectClassName never lands on the wrapper");
});

test("the component guide describes the 2px height difference and how to align a field beside a button", () => {
  const guide = readFileSync(join(import.meta.dirname, "../../../docs/frontend/components.md"), "utf8");
  const fields = guide.split("\n").find(line => line.startsWith("| Field、Input、Textarea、Select |")) ?? "";
  assert.match(fields, /输入框和下拉框高 36px，默认按钮高 38px，相差 2px/);
  assert.match(fields, /并排时在同一行内垂直居中/);
});

test("components use tokens, not colour literals, except the avatar illustration", () => {
  const dir = join(import.meta.dirname, "../src/components");
  for (const file of readdirSync(dir).filter(name => name !== "avatar.tsx")) {
    const source = readFileSync(join(dir, file), "utf8");
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${file} hard-codes a colour`);
  }
});
