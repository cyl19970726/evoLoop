// The figure in an agent's avatar is read from its duty's own record (shared/dutyGlyph.ts): the template first, then the words of the title, and a
// person when neither says what kind of work it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultGlyph, dutyGlyph } from "../src/shared/dutyGlyph.ts";

test("a duty's template decides its figure before its title does", () => {
  assert.equal(dutyGlyph({ templateKey: "functional-development", title: "代码审阅" }), "code", "the template wins over the words");
  assert.equal(dutyGlyph({ templateKey: "development-workflow", title: "前端实现" }), "cycle");
  assert.equal(dutyGlyph({ templateKey: "architecture", title: "随便起的名字" }), "document");
  assert.equal(dutyGlyph({ templateKey: "lead", title: "" }), "leader");
  // A template the table does not know falls through to the title.
  assert.equal(dutyGlyph({ templateKey: "something-new", title: "代码审阅" }), "search-check");
});

test("without a template, the words of the title say the kind of work", () => {
  const cases: [string, string][] = [
    ["开发流程与规范", "cycle"], // workflow, not development: two turning arrows, not angle brackets
    ["代码审阅", "search-check"], // review, not development
    ["文档整理", "document"],
    ["前端实现", "code"],
    ["功能开发（Codex）", "code"],
    ["验收", "search-check"],
    ["独立验收", "search-check"],
    ["设计走查", "search-check"],
    ["方案审阅（GPT）", "search-check"],
    ["模拟用户", "person"],
    ["体验设计", "palette"],
    ["架构设计", "document"],
    ["CI/CD 优化", "cycle"],
    ["CI / CD 优化（GPT）", "cycle"],
    ["文档与架构", "document"],
    ["统筹", "leader"],
    ["复盘", "replay"],
    ["需求整理", "message"],
  ];
  for (const [title, glyph] of cases) assert.equal(dutyGlyph({ title }), glyph, title);
});

test("a duty that says nothing about its work, or is not read, is a person", () => {
  assert.equal(defaultGlyph, "person");
  for (const duty of [null, undefined, {}, { title: "" }, { title: "   " }, { title: null, templateKey: null }, { title: "小张" }, { title: "杂项" }])
    assert.equal(dutyGlyph(duty), "person", JSON.stringify(duty));
});
