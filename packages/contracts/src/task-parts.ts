import { z } from "zod";

/**
 * What a Task hands in, in pieces (docs/architecture/contracts.md, 一件任务交几样). One Delivery still names one main piece; the others go
 * beside it in `parts`. A Task that hands in one thing writes none of this. The database only asks for a list, so a new kind is a new row here.
 */
const kinds = ["pull_request", "prototype", "document", "link"] as const;
export type PartKind = typeof kinds[number];
export const maxParts = 8;
const kind = z.enum(kinds), name = z.string().trim().min(1).max(40), text = z.string().trim().min(1).max(4000);

/** What a Task asks for. `without` keeps a piece on the list and says why it is not wanted. `name` left out is the kind's own title. */
export const taskPartsSchema = z.array(z.strictObject({ kind, name: name.optional(), without: text.optional() })).max(maxParts);
/** What a Delivery hands in beside its main piece. `name` has no default: the saved request, the signature and the receipt carry the same words. */
export const deliveryPartsSchema = z.array(z.strictObject({ kind, name, artifactRef: text, artifactRevision: text,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/i).optional() })).min(1).max(maxParts);

export type TaskPartInput = z.infer<typeof taskPartsSchema>[number];
/** `fromMethod`: the Task's method page asks for this piece. Only the service writes it. */
export interface TaskPart { kind: PartKind; name: string; without?: string; fromMethod?: true }
export type DeliveryPart = z.infer<typeof deliveryPartsSchema>[number];

/** One kind, one row: its title, how it is handed in, who looks at it. */
export const partWords: Record<PartKind, { title: string; handIn: string; checkedBy: string }> = {
  pull_request: { title: "PR", handIn: "写在主件：PR 网址，加 40 位完整提交", checkedBy: "没参与的人照每一条点一遍" },
  prototype: { title: "画稿", handIn: "系统里的一份文档，指到哪一版", checkedBy: "使用者看一眼" },
  document: { title: "文档", handIn: "系统里的一份文档，指到哪一版", checkedBy: "没参与的人照着做一遍" },
  link: { title: "链接", handIn: "一个网址，加一个版本或日期（2026-12-26 这样写）", checkedBy: "点得开，内容对" },
};
/** The pieces a method page names in its `parts` line, by their titles: `PR、文档`. A word that is no title comes back as it is written. */
export function namedKinds(line: string): { kinds: PartKind[]; unknown: string[] } {
  const words = [...new Set(line.split(/[、，,]/).map(word => word.trim()).filter(Boolean))];
  const kindOf = (word: string) => kinds.find(item => partWords[item].title === word);
  return { kinds: words.flatMap(word => kindOf(word) ?? []), unknown: words.filter(word => !kindOf(word)) };
}
/** 文档「装法说明」; a piece named after its kind is just 文档. */
export const partTitle = (part: { kind: PartKind; name: string }): string =>
  part.name === partWords[part.kind].title ? part.name : `${partWords[part.kind].title}「${part.name}」`;
