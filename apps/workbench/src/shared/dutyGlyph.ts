// The figure in an agent's avatar says what kind of work its duty does, as the design canvas draws it: angle brackets for development, a document for
// documents and architecture, a magnifier with a tick for review and acceptance, two turning arrows for workflow and CI, a person for a simulated user,
// a flag for Leader (docs/frontend/visual-language-design.md, 身份). The colour says which duty; two duties of one kind share the figure and differ in colour.
// Kinds of work the canvas does not draw take a figure from its own icon set (a palette for design, a compass for product, a speech bubble for requirements).
// No record stores a figure, so it is read from what the duty's own record says: its template first, then the words of its title. A duty whose title
// names no kind of work is drawn as the duty card, the same figure the workbench uses for 职责 itself, which claims nothing about the work; only an
// agent whose duty is not read at all is a person.
import type { IconName } from "@evoloop/ui";

/** What a figure is read from: a duty record's proposal, or the duty as a session carries it. */
export interface GlyphSource { title?: string | null | undefined; templateKey?: string | null | undefined }

// Leader's flag comes from the template alone: a title that happens to say 统筹 or "leader" does not make a duty Leader.
const byTemplate: Record<string, IconName> = {
  lead: "leader", cognition: "library", division: "branch",
  product: "compass", architecture: "document", "development-workflow": "cycle", "functional-development": "code",
};

// The words that name a kind of work. English words are matched whole, so "Latest" is not a test and "Preview" is not a review.
const kinds: readonly (readonly [RegExp, IconName])[] = [
  [/复盘|回顾|\b(?:retro\w*|evocation)\b/gi, "replay"],
  [/审阅|审查|评审|审计|验收|走查|检查|测试|\b(?:reviews?|reviewer|accept\w*|audit\w*|tests?|testing|tester|qa)\b/gi, "search-check"],
  // "DevOps" reads as "Dev Ops" once camel case is split, so the word is matched with or without the space.
  [/流程|规范|集成|部署|运维|\bci\s*\/?\s*cd\b|\b(?:workflows?|pipelines?|deploy\w*|dev\s*ops)\b/gi, "cycle"],
  [/文档|架构|\b(?:documents?|documentation|docs|architect\w*)\b/gi, "document"],
  // Standing in for a user is a kind of work; "user" alone is what other work is done for (用户体验设计 is design, 用户端开发 is development).
  // "UserTest", "User Testing" and 用户测试 are testing, as 测试 is: a review, not the person. 亲用 is this project's word for using the work for real
  // in a user's place (独立亲用, 用户亲用, 亲用者), and 试用 the same: the person.
  [/模拟用户|用户模拟|虚拟用户|亲用|试用|\b(?:personas?|simulated\s+users?|user\s+simulat\w*)\b/gi, "person"],
  [/需求|\brequirements?\b/gi, "message"],
  [/产品|\bproducts?\b/gi, "compass"],
  // 产品设计 is design (产品 says what is designed), but only as the last kind of work named: 产品设计评审 is a review, 产品设计系统开发 is
  // development. It comes after 产品 in this list, so on a tie of ends it wins.
  [/产品\s*设计|\bproducts?\s+design\w*/gi, "palette"],
  // "Dev" on its own is development (Claude3Dev, Dev); "Dev Ops" ends later as workflow, and "device" is not the word.
  [/开发|实现|前端|后端|\b(?:develop\w*|implement\w*|frontend|backend|coding|code|devs?)\b/gi, "code"],
];
// Design is what a title is about only when nothing else is: 架构设计 is architecture, 设计走查 is a review, 设计系统开发 is development.
// "Redesign" is design.
const design = /设计|视觉|\b(?:re)?design\w*\b/i;
/**
 * Record names written as identifiers read as words: `code_review`, `user-test` and `UserTest` are "code review", "user test", "User Test";
 * an acronym before a word is split from it (`PRReview`, `QAEngineer`, `UXDesign` are "PR Review", "QA Engineer", "UX Design"), and so is a word
 * after a number (`GPT4Reviewer`, `Claude3Dev` are "GPT4 Reviewer", "Claude3 Dev").
 */
const words = (title: string) => title.replace(/[_-]+/g, " ").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/([a-z\d])([A-Z])/g, "$1 $2");
// Round, square and lenticular brackets, half and full width: 开发 [审阅] and 开发【测试】 are read as 开发（审阅）.
const bracketed = /\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g;
// Tools and models that run an agent, which a name's brackets usually carry: their words ("Claude Code", "claude-code") say nothing about the work.
const runners = /\b(?:claude(?:\s+code)?|codex|code|gpt[\w.]*|o\d\w*|gemini|copilot|cursor|kimi|deepseek|qwen|llama|sonnet|opus|haiku|anthropic|openai)\b/gi;

/** The figure of an agent whose duty is not read: a person, which is all that is known. */
export const defaultGlyph: IconName = "person";
/** The figure of a duty whose record names no kind of work: the duty card. */
export const plainDutyGlyph: IconName = "id-card";

/**
 * The figure of a duty. Always answers. A title is read by its last word (or phrase) that names a kind of work, since that is the work itself and the words
 * before it say what it is done on: 产品开发 and 需求实现 are development, 代码审阅 is review, 开发流程与规范 is workflow.
 */
export function dutyGlyph(duty: GlyphSource | null | undefined): IconName {
  if (!duty) return defaultGlyph;
  const template = duty.templateKey ? byTemplate[duty.templateKey] : undefined;
  if (template) return template;
  const whole = duty.title ? words(duty.title).trim() : "";
  if (!whole) return plainDutyGlyph;
  // What a name says in brackets is usually which model or tool runs it (功能开发（Codex）, 测试 (claude-code)): when the words outside the
  // brackets name a kind of work, the brackets are left out. When they name none (Claude (代码审阅), (QA)), the brackets are what says it, read
  // without the names of tools and models in them, so 小张 (Claude Code) is still the duty card and not development.
  const outside = whole.replace(bracketed, " ").trim();
  if (outside) { const kind = kindOf(outside); if (kind) return kind; }
  const inside = (whole.match(bracketed) ?? []).map(part => part.slice(1, -1).replace(runners, " ")).join(" ");
  return kindOf(inside) ?? plainDutyGlyph;
}

/** The kind of work a title names, or null. */
function kindOf(title: string): IconName | null {
  let found: IconName | null = null, at = -1;
  // Compared by where a match ends, and on a tie the later kind in the list wins, so a phrase ("user test", the person) wins over the word
  // that ends it ("test", a review).
  for (const [pattern, glyph] of kinds) for (const match of title.matchAll(pattern)) {
    const end = (match.index ?? -1) + match[0].length;
    if (end >= at) { at = end; found = glyph; }
  }
  return found ?? (design.test(title) ? "palette" : null);
}
