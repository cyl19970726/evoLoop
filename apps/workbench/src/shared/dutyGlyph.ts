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
  [/审阅|审查|评审|验收|走查|检查|测试|\b(?:reviews?|reviewer|accept\w*|audit\w*|tests?|testing|tester|qa)\b/gi, "search-check"],
  [/流程|规范|集成|部署|运维|\bci\s*\/?\s*cd\b|\b(?:workflows?|pipelines?|deploy\w*|devops)\b/gi, "cycle"],
  [/文档|架构|\b(?:documents?|documentation|docs|architect\w*)\b/gi, "document"],
  // Standing in for a user is a kind of work; "user" alone is what other work is done for (用户体验设计 is design, 用户端开发 is development).
  [/模拟用户|用户模拟|虚拟用户|\b(?:personas?|simulated\s+users?|user\s+simulat\w*)\b/gi, "person"],
  [/需求|\brequirements?\b/gi, "message"],
  [/产品|\bproducts?\b/gi, "compass"],
  [/开发|实现|前端|后端|\b(?:develop\w*|implement\w*|frontend|backend|coding|code)\b/gi, "code"],
];
// Design is what a title is about only when nothing else is: 架构设计 is architecture, 设计走查 is a review, 设计系统开发 is development.
const design = /设计|视觉|\bdesign\w*\b/i;

/** The figure of an agent whose duty is not read: a person, which is all that is known. */
export const defaultGlyph: IconName = "person";
/** The figure of a duty whose record names no kind of work: the duty card. */
export const plainDutyGlyph: IconName = "id-card";

/**
 * The figure of a duty. Always answers. A title is read by its last word that names a kind of work, since that is the work itself and the words
 * before it say what it is done on: 产品开发 and 需求实现 are development, 代码审阅 is review, 开发流程与规范 is workflow.
 */
export function dutyGlyph(duty: GlyphSource | null | undefined): IconName {
  if (!duty) return defaultGlyph;
  const template = duty.templateKey ? byTemplate[duty.templateKey] : undefined;
  if (template) return template;
  const title = duty.title?.trim();
  if (!title) return plainDutyGlyph;
  let found: IconName | undefined, at = -1;
  for (const [words, glyph] of kinds) for (const match of title.matchAll(words)) if ((match.index ?? -1) > at) { at = match.index ?? -1; found = glyph; }
  return found ?? (design.test(title) ? "palette" : plainDutyGlyph);
}
