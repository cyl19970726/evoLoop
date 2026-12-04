import type { TaskAttentionFollowUp } from "./task-attention.js";

/** The heading opts into asking for an opinion even when its author left a required field blank. */
export function hasTaskOpinionRequest(content: string, acceptance = ""): boolean {
  if (/^(?:[ \t]*\r?\n)*## 请你给意见[ \t]*(?:\r?\n|$)/u.test(content)) return true;

  // A legacy author may have recorded the intent in both fixed fields before adding the question section.
  // Require explicit instructions to give an opinion and to supply a concrete question. Never derive the question itself.
  const firstSection = content.trimStart().replace(/^#{1,6}[ \t]+[^\n]+\n/u, "").split(/^#{1,6}[ \t]+/mu, 1)[0]!;
  return explicitlyRequestsOpinion(firstSection) && explicitlyRequestsOpinion(acceptance);
}

function explicitlyRequestsOpinion(text: string): boolean {
  const clauses = text.split(/[。！；，\n]+/u).map(clause => clause.trim());
  const asksReader = /^(?:请本人|指定本人|由本人|请使用者本人)(?:就|对)[\p{L}\p{N}·、（）「」 ]{1,60}(?:给意见|给出意见|提供意见|提供反馈)$/u;
  const owesQuestion = /^(?:(?:具体(?:待答)?问题由)[\p{L}\p{N}· ]{1,24}补充|(?:提出人|作者|负责人)须先(?:给出|补充|写清)具体问题)(?:和背景|与背景)?$/u;
  return clauses.some(clause => asksReader.test(clause)) && clauses.some(clause => owesQuestion.test(clause));
}

// An opt-in block at the start of the fixed Task body. Each value is one plain-text paragraph on one line.
export function taskOpinionPrompt(content: string): { context: string; question: string } | null {
  const block = content.replace(/\r\n/g, "\n");
  const fields = /^(?:[ \t]*\n)*## 请你给意见\n[ \t]*\n决定：([^\n]+)\n[ \t]*\n问题：([^\n]+)(?:\n[ \t]*\n|\n?$)/u.exec(block);
  if (!fields || !fields[1]!.trim() || !fields[2]!.trim()) return null;
  return { context: fields[1]!.trim(), question: fields[2]!.trim() };
}

export const taskOpinionReason = "指定使用者本人查阅本次固定成果后提交意见。是否采纳或实施，由后续决定。";

export type TaskReaderState =
  | { kind: "followed"; summary: string; nextCheckAt: string | null;
      nextTask: { id: string; title: string; owner: string; state: "open" | "done" | "cancelled" }; evidence: { taskId: string; revisionId: string } }
  | { kind: "opinion" | "acceptance" | "missing-question" | "waiting-delivery" | "waiting-precondition" | "answered"; consumer: string };

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const taskIdFormat = new RegExp("^" + uuid + "$", "i");
const fixedTask = new RegExp("^task:(" + uuid + ")@(" + uuid + ")$", "i");

/** A current acted handoff names a real next task and a fixed task revision. A separate implementation must already be closed at that revision. */
export function taskOpinionHandoff(taskId: string, revisionId: string, followUp: Pick<TaskAttentionFollowUp,
  "taskId" | "taskRevisionId" | "decision" | "waitingOn" | "evidenceRef" | "actionTaken" | "nextCheckAt" | "updatedAt"> | null | undefined, deliveredAt?: string | null) {
  if (!followUp || followUp.taskId !== taskId || followUp.taskRevisionId !== revisionId ||
      (deliveredAt && Date.parse(deliveredAt) > Date.parse(followUp.updatedAt)) || followUp.decision !== "acted" || followUp.waitingOn?.kind !== "task" ||
      !followUp.waitingOn.id || !taskIdFormat.test(followUp.waitingOn.id) || followUp.waitingOn.id === taskId || !followUp.evidenceRef) return null;
  const evidence = fixedTask.exec(followUp.evidenceRef);
  if (!evidence || evidence[1] === taskId) return null;
  return { nextTaskId: followUp.waitingOn.id, evidence: { taskId: evidence[1]!, revisionId: evidence[2]! },
    nextCheckAt: followUp.nextCheckAt,
    summary: followUp.actionTaken.trim().split(/\r?\n/, 1)[0]!.split(/(?<=[。！？])\s*/u, 2).join("") };
}
