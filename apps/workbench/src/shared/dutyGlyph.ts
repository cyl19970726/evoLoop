// The figure in an agent's avatar says what kind of work its duty does, as the design canvas draws it: angle brackets for development, a document for
// documents and architecture, a magnifier with a tick for review and acceptance, two turning arrows for workflow and CI, a person for a simulated user,
// a flag for Leader (docs/frontend/visual-language-design.md, 身份). Kinds of work the canvas does not draw take a figure from its own icon set
// (a palette for design, a compass for product, a speech bubble for requirements). The colour says which duty; two duties of one kind share the figure and differ in colour.
// No record stores a figure, so it is read from what the duty's own record says: its template first, then the words of its title. A duty that says
// neither is drawn as a person, which claims nothing about its work.
import type { IconName } from "@evoloop/ui";

/** What a figure is read from: a duty record's proposal, or the duty as a session carries it. */
export interface GlyphSource { title?: string | null | undefined; templateKey?: string | null | undefined }

const byTemplate: Record<string, IconName> = {
  lead: "leader", cognition: "library", division: "branch",
  product: "compass", architecture: "document", "development-workflow": "cycle", "functional-development": "code",
};

// In this order, so 开发流程 is workflow and 代码审阅 is review, not development.
const byTitle: readonly (readonly [RegExp, IconName])[] = [
  [/统筹|leader/i, "leader"],
  [/复盘|回顾|retro|evocation/i, "replay"],
  [/审阅|审查|评审|验收|走查|检查|测试|review|accept|audit|test|\bqa\b/i, "search-check"],
  [/流程|规范|集成|发布|部署|运维|ci\s*\/?\s*cd|workflow|pipeline|release|deploy|devops/i, "cycle"],
  [/文档|架构|document|docs|architect/i, "document"],
  [/设计|视觉|design/i, "palette"],
  [/用户|user|persona/i, "person"],
  [/需求|requirement/i, "message"],
  [/产品|product/i, "compass"],
  [/开发|实现|前端|后端|工程|develop|implement|frontend|backend|engineer|coding|code/i, "code"],
];

/** The figure for the unknown: a person. */
export const defaultGlyph: IconName = "person";

/** The figure of a duty. Always answers: a duty that is not read, or says nothing about its work, is a person. */
export function dutyGlyph(duty: GlyphSource | null | undefined): IconName {
  const template = duty?.templateKey ? byTemplate[duty.templateKey] : undefined;
  if (template) return template;
  const title = duty?.title?.trim();
  if (!title) return defaultGlyph;
  return byTitle.find(([words]) => words.test(title))?.[1] ?? defaultGlyph;
}
