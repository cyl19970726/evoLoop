// 环环, the mark on legs: five drawings of one figure, and the few movements of each (pages/agent/Buddy.tsx, agent.css).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Logo } from "@evoloop/ui";
import { Buddy, type Mood } from "../src/renderer/pages/agent/Buddy";

// The suite runs from the repository root, where JSX compiles to React.createElement.
Object.assign(globalThis, { React });
const h = React.createElement;
const page = (path: string) => readFileSync(new URL(`../src/renderer/${path}`, import.meta.url), "utf8");
const css = page("pages/agent/agent.css").replace(/\/\*[\s\S]*?\*\//g, ""), source = page("pages/agent/Buddy.tsx");
const draw = (mood: Mood, more: { still?: boolean; size?: number } = {}) => renderToStaticMarkup(h(Buddy, { mood, ...more }));
const moving = (markup: string) => [...new Set([...markup.matchAll(/class="(buddy-[\w-]+)"/g)].map(match => match[1]!))].sort();
const moods: Record<Mood, string[]> = {
  think: ["buddy-dot", "buddy-look"], work: ["buddy-bob", "buddy-dash", "buddy-leg-left", "buddy-leg-right"], wait: ["buddy-blink", "buddy-wave"], rest: ["buddy-breathe", "buddy-doze"], stop: [],
};

test("each mood is a drawing of its own, of one size, that a reader of screens passes over", () => {
  const all = (Object.keys(moods) as Mood[]).map(mood => {
    const markup = draw(mood);
    assert.match(markup, /^<svg width="28" height="28" viewBox="0 0 64 64"[^>]* aria-hidden="true" data-mood="\w+" class="buddy /, mood);
    assert.deepEqual(moving(markup), moods[mood], `${mood}: what moves`);
    assert.doesNotMatch(markup, /<style|<text|#[0-9a-f]{6}/i, `${mood}: no style sheet, words or colours of its own`);
    return markup.replace(/ data-mood="\w+"/, "").replace(/buddy(?!-)\w+/g, "");
  });
  assert.equal(new Set(all).size, 5);
  assert.match(draw("wait"), /cx="61"[^>]*var\(--warning\)/, "what it holds up is yellow: a person is to act");
  assert.match(draw("stop"), /cx="53"[^>]*var\(--danger\)/); assert.match(draw("stop", { size: 52 }), /^<svg width="52" height="52" viewBox="0 0 64 64"/, "larger at the head of a card");
});

test("beside the product's marks on one page every shading keeps its own name", () => {
  const markup = renderToStaticMarkup(h("div", null, h(Logo, {}), h(Buddy, { mood: "think" }), h(Logo, { size: 16 }), h(Buddy, { mood: "stop" })));
  const ids = [...markup.matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1]!);
  assert.equal(new Set(ids).size, 4, String(ids));
  for (const id of ids) { assert.match(id, /^[A-Za-z][A-Za-z0-9]*$/); assert.ok(markup.includes(`url(#${id})`), id); }
});

test("its movements touch nothing else: every name begins with buddy-, and each is used and defined", () => {
  const frames = [...css.matchAll(/@keyframes ([\w-]+)/g)].map(match => match[1]!).filter(name => !name.startsWith("agent-"));
  const used = [...new Set(Object.values(moods).flat())].sort();
  assert.deepEqual(frames.sort(), used, "a movement for each part that moves, and no other");
  for (const name of used) assert.match(css, new RegExp(`\\.buddy \\.${name} \\{ animation: ${name} `), name);
  assert.doesNotMatch(css, /(^|[\s,}])\*\s*[,{]/, "no rule for everything");
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|<style/);
});

test("resting, it moves for ten seconds and no more; found resting, or where less motion is asked for, not at all", () => {
  for (const name of moods.rest) {
    const [, seconds, times] = new RegExp(`animation: ${name} ([\\d.]+)s [\\w-]+ ([\\d.]+)`).exec(css)!;
    const delays = [...draw("rest").matchAll(new RegExp(`class="${name}"(?: style="animation-delay:([\\d.]+)s")?`, "g"))].map(match => Number(match[1] ?? 0));
    assert.ok(delays.length > 0 && Math.max(...delays) + Number(seconds) * Number(times) <= 10, `${name}: ${seconds}s, ${times} times`);
  }
  assert.match(draw("rest", { still: true }), /^<svg [^>]*class="buddy flex-none buddy-still"/); assert.doesNotMatch(draw("rest"), /buddy-still/);
  assert.match(css, /\.buddy-still \[class\^="buddy-"\] \{ animation: none !important; \}/);
  assert.match(css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)")), /\.buddy \[class\^="buddy-"\] \{ animation: none !important; \}/);
});
