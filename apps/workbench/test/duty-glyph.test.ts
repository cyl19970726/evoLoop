// The figure in an agent's avatar is read from its duty's own record (shared/dutyGlyph.ts): the template first, then the last word of the title that
// names a kind of work. A duty that names none is the duty card; an agent whose duty is not read is a person.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultGlyph, dutyGlyph, plainDutyGlyph } from "../src/shared/dutyGlyph.ts";

test("a duty's template decides its figure before its title does", () => {
  assert.equal(dutyGlyph({ templateKey: "functional-development", title: "代码审阅" }), "code", "the template wins over the words");
  assert.equal(dutyGlyph({ templateKey: "development-workflow", title: "前端实现" }), "cycle");
  assert.equal(dutyGlyph({ templateKey: "architecture", title: "随便起的名字" }), "document");
  assert.equal(dutyGlyph({ templateKey: "lead", title: "" }), "leader");
  // Leader's flag is the template's alone: a title that says 统筹 or "leader" does not make a duty Leader.
  for (const title of ["统筹", "统筹规划开发", "Leaderboard 功能开发", "Team Leader"]) assert.notEqual(dutyGlyph({ title }), "leader", title);
  // A template the table does not know falls through to the title.
  assert.equal(dutyGlyph({ templateKey: "something-new", title: "代码审阅" }), "search-check");
});

test("without a template, the last word of the title that names a kind of work decides", () => {
  const cases: [string, string][] = [
    // As the drawings draw them.
    ["功能开发", "code"], ["功能开发（Codex）", "code"], ["前端实现", "code"],
    ["文档与架构", "document"], ["文档整理", "document"],
    ["模拟用户", "person"],
    ["方案审阅", "search-check"], ["方案审阅（GPT）", "search-check"], ["验收", "search-check"], ["独立验收", "search-check"],
    ["CI/CD 优化", "cycle"], ["CI / CD 优化（GPT）", "cycle"],
    ["复盘", "replay"], ["需求整理", "message"], ["产品", "compass"],
    // The work is the last such word; the words before it say what it is done on.
    ["开发流程与规范", "cycle"], // workflow, not development
    ["代码审阅", "search-check"], // review, not development
    ["产品开发", "code"], ["需求开发", "code"], ["需求实现", "code"], ["用户端开发", "code"], ["UserService 开发", "code"],
    ["统筹规划开发", "code"], ["Leaderboard 功能开发", "code"],
    ["Code Review", "search-check"], ["Frontend Development", "code"], ["QA Engineer", "search-check"],
    // Design is the work only when nothing else is named.
    ["体验设计", "palette"], ["UI 设计", "palette"], ["Visual Design", "palette"], ["用户体验设计", "palette"], ["用户界面设计", "palette"],
    ["产品设计", "palette"], ["Product Design", "palette"], ["Redesign", "palette"],
    // Only standing in for a user is the person; "user" alone is what other work is done for.
    ["用户模拟", "person"], ["Simulated User", "person"], ["用户研究", "id-card"], ["User Research", "id-card"],
    ["架构设计", "document"], ["设计走查", "search-check"], ["设计系统开发", "code"],
    // English words are matched whole.
    ["Latest", "id-card"], ["Contest", "id-card"], ["Preview", "id-card"], ["Username 维护", "id-card"],
    // Publishing content is not a release pipeline.
    ["内容发布", "id-card"],
    // Names written as identifiers (inventory B41): underscores, hyphens and camel case separate words; 审计 is a review.
    ["code_review", "search-check"], ["code-review", "search-check"], ["CodeReview", "search-check"],
    // Testing by a user is testing (acceptance of package 1): read as 测试 is.
    ["UserTest", "search-check"], ["user_test", "search-check"], ["User Testing", "search-check"], ["用户测试", "search-check"],
    // An acronym before a word splits from it; a model or tool named in brackets is not a kind of work.
    ["PRReview", "search-check"], ["QAEngineer", "search-check"], ["UXDesign", "palette"], ["UIDesigner", "palette"],
    ["测试 (claude-code)", "search-check"], ["测试（claude-code）", "search-check"], ["文档整理 (Codex)", "document"], ["方案审阅 (code-reviewer)", "search-check"],
    // Only when the words outside name a kind of work are the brackets left out; otherwise the brackets say it.
    ["Claude (代码审阅)", "search-check"], ["(QA)", "search-check"], ["（测试）", "search-check"], ["小张（文档整理）", "document"], ["Codex (frontend)", "code"],
    ["小张 (Claude)", "id-card"],
    // A tool's or model's name in brackets is not a kind of work: "code" in Claude Code is not development (acceptance of #570).
    ["小张 (Claude Code)", "id-card"], ["小张 (claude-code)", "id-card"], ["Agent (claude-code)", "id-card"], ["小张（Codex）", "id-card"],
    ["助手 (Claude Code 代码审阅)", "search-check"], ["助手 (claude-code, frontend)", "code"],
    // DevOps survives the camel-case split (main read it as workflow).
    ["DevOps", "cycle"], ["devops", "cycle"], ["Dev Ops 工程", "cycle"],
    // 产品设计 is design only as the last kind of work named.
    ["产品设计评审", "search-check"], ["产品设计走查", "search-check"], ["Product Design Review", "search-check"], ["产品设计系统开发", "code"],
    ["安全审计", "search-check"], ["frontend_dev", "code"], ["Name_Registry", "id-card"],
    // 亲用 and 试用 (using the work for real in a user's place) are the person; 用户测试 stays a review, and a review named after it wins (closing round).
    ["独立亲用", "person"], ["用户亲用", "person"], ["亲用者", "person"], ["用户试用", "person"], ["试用者", "person"],
    ["用户测试", "search-check"], ["亲用验收", "search-check"], ["亲用工具开发", "code"],
    // Square and lenticular brackets are brackets: the words outside decide, the inside only when they name nothing.
    ["开发 [审阅]", "code"], ["开发【测试】", "code"], ["小张 [审阅]", "search-check"], ["小张【文档】", "document"], ["小张 [Claude Code]", "id-card"],
    // A word after a number is its own word; "Dev" alone is development, "DevOps" still workflow and "Device" not development.
    ["GPT4Reviewer", "search-check"], ["Claude3Dev", "code"], ["Dev", "code"], ["dev", "code"], ["Web3Docs", "document"],
    ["Claude3DevOps", "cycle"], ["Device 管理", "id-card"], ["GPT4", "id-card"], ["Qwen2", "id-card"],
  ];
  for (const [title, glyph] of cases) assert.equal(dutyGlyph({ title }), glyph, title);
});

test("a duty that names no kind of work is the duty card; an agent whose duty is not read is a person", () => {
  assert.equal(plainDutyGlyph, "id-card");
  for (const duty of [{}, { title: "" }, { title: "   " }, { title: null, templateKey: null }, { title: "小张" }, { title: "杂项" }, { title: "Software Engineer" }])
    assert.equal(dutyGlyph(duty), "id-card", JSON.stringify(duty));
  assert.equal(defaultGlyph, "person");
  for (const duty of [null, undefined]) assert.equal(dutyGlyph(duty), "person", String(duty));
  // Two different figures: a duty that names no work must not look like 模拟用户, whose figure is the person.
  assert.notEqual(plainDutyGlyph, defaultGlyph);
});
