import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { stageStatusLabel, type StageProjectionStage } from "@evoloop/contracts/stage-projection";
import type { TaskAttentionFollowUp, TaskTimingView } from "@evoloop/contracts";
import { phaseStatus, taskStateStatus } from "../../shared/taskStatus";
import { observationResultLabel } from "../workflow";
import { dayNumberOf, plainLine } from "./todayPresentation";

const reportStatusLabels: Record<string, string> = {
  ...Object.fromEntries(Object.entries({ ...taskStateStatus, ...phaseStatus }).map(([state, presentation]) => [state, presentation.label])),
  ...stageStatusLabel,
};
const fieldSeparator = String.raw`[ \t]*(?:[：:=]|为|是|[ \t]+is\b)[ \t]*`;
const wholeValue = String.raw`(["'\x60“‘「『]?)([a-zA-Z][a-zA-Z0-9_]*)(["'\x60”’」』]?)(?=[ \t]*(?:$|[\r\n。！？；;，,!?]|[.](?=$|[ \t\r\n])))`;
const statusField = String.raw`状态|阶段|进展|status|phase`;
const observationField = String.raw`(?:验收|使用)[ \t]*的?[ \t]*(?:观察(?:[ \t]*的?[ \t]*结果)?|结果)|观察[ \t]*的?[ \t]*结果|(?:review|observation)[ \t]+result`;
const quotedValueEnd: Record<string, string> = {
  "": "", '"': '"', "'": "'", "\x60": "\x60", "“": "”", "‘": "’", "「": "」", "『": "』",
};
// Check the field next to the scalar. A name or time qualifier earlier in the sentence carries no status information.
const reportValue = new RegExp(
  String.raw`(?<![\w\p{Pd}])((?:(${statusField})|${observationField})${fieldSeparator}|验收者已签[ \t]+)${wholeValue}`,
  "giu",
);

export const isOpenWork = (item: LeaderWorkTask) => item.taskState === "todo" || item.taskState === "in_progress";

/** Keep source wording and line breaks, presenting documented status values in reader-facing words. */
export function reportSourceText(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/https?:\/\/[^\s。，；）]+/gu, "")
    .replace(/(?:\b(?:task|document|delivery|run):)?\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "")
    .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b|\b\d{40,64}\b/giu, "")
    .replace(reportValue, (match, field: string, stateField: string | undefined, opening: string, value: string, closing: string) => {
      const labels: Readonly<Record<string, string>> = stateField ? reportStatusLabels : observationResultLabel;
      if (quotedValueEnd[opening] !== closing || !Object.hasOwn(labels, value)) return match;
      const label = labels[value];
      return opening === "\x60" ? field + label : field + opening + label + closing;
    })
    .replace(/(?<![\w-])(?:stage_overdue|activity_without_progress|observation_gap)(?![\w-])/gu, "")
    .trim();
}

export function reportText(value: string | null | undefined): string {
  return reportSourceText(plainLine(value ?? "")).replace(/\x60/gu, "").replace(/\s+/gu, " ").trim();
}

const currentReview = "(?:本次|此次|本轮)回看";
const reviewActor = String.raw`([\p{L}\p{N}][\p{L}\p{N} ·\p{Pd}]{0,39}?)`;
const reviewDeclarations = [
  new RegExp(String.raw`^${currentReview}[，,]?\s*由\s*${reviewActor}\s*(?:负责|牵头)?\s*(?:发起|启动)$`, "u"),
  new RegExp(String.raw`^${reviewActor}\s*(?:负责|牵头)\s*(?:发起|启动)\s*${currentReview}$`, "u"),
  new RegExp(String.raw`^${reviewActor}\s*是\s*${currentReview}的发起人$`, "u"),
];
const uncertainReviewActor = /上次|上轮|此前|之前|历史|原定|如果|若|可能|可以|暂定|待(?:定|确认|登记|指定)|未(?:登记|确定|指定)|谁|何人|哪[位个]|拟由|建议|计划|或|不由|不负责|无需|[不未]$/u;

/** Quote a standalone current initiation declaration. Other review roles do not appoint an initiator. */
export function reviewInitiation(checkMethod: string | null) {
  const instructions = (checkMethod ?? "")
    .replace(/^[ \t]*>.*$/gmu, "〈引文〉")
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\r\n]*\x60|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)/gu, "〈引文〉");
  const declarations = new Map<string, string>();
  for (const line of instructions.split(/(?<=[。！？!?；;])|[\r\n]+/u)) {
    const sentence = line.trim();
    if (/^(?:样本|算到了|算没到|历史记录|上[次轮]回看记录)\s*[:：]/u.test(sentence)) break;
    const clause = sentence.replace(/[。；;.]$/u, "").trimEnd();
    const actor = reviewDeclarations.map(pattern => pattern.exec(clause)?.[1]?.trim()).find(Boolean);
    if (!actor || uncertainReviewActor.test(actor) || reportSourceText(sentence) !== sentence) continue;
    if (!declarations.has(actor)) declarations.set(actor, sentence);
  }
  const declaration = declarations.size === 1 ? declarations.entries().next().value : undefined;
  return declaration ? { actor: declaration[0], sentence: declaration[1] } : null;
}

export const reviewInitiationSentence = (checkMethod: string | null) => reviewInitiation(checkMethod)?.sentence ?? null;

export function goalDigest(outcome: string | undefined, todayKey: string) {
  const goal = reportText(outcome);
  // The Goal record has no due-date field. Accept only an unambiguous date stated as its opening deadline.
  const due = /^(?:到|截至)\s*(\d{4}-\d{2}-\d{2})(?=[\s，、。])/u.exec(goal)?.[1];
  const finish = dayNumberOf(due), today = dayNumberOf(todayKey);
  const days = finish !== null && today !== null ? finish - today : null;
  return {
    outcome: goal.split(/[。：；！？]/u, 1)[0]?.replace(/^(?:到|截至)\s*\d{4}-\d{2}-\d{2}[，、\s]*/u, "").trim(),
    deadline: days === null ? "目标到期日未登记" : `目标 ${due} 到期（${days > 0 ? `还有 ${days} 天` : days === 0 ? "今天到期" : `已过 ${-days} 天`}）`,
  };
}

export type WorkWait =
  | { kind: "task"; id: string; title?: string; nextCheckAt?: string | null }
  | { kind: "time"; at: string };

export function currentWait(item: LeaderWorkTask, followUp: TaskAttentionFollowUp | null | undefined, executeAt: string | undefined, now: number): WorkWait | null {
  if (!isOpenWork(item)) return null;
  const current = followUp?.taskRevisionId === item.currentRevisionId && followUp.taskId === item.taskId ? followUp : null;
  if (item.reader?.kind === "followed" && item.reader.nextTask.state === "open")
    return { kind: "task", ...item.reader.nextTask, nextCheckAt: item.reader.nextCheckAt };
  const futureAt = [current?.nextCheckAt, executeAt].find(at => at && Date.parse(at) > now);
  const waitingFor = item.timing?.current.waitingFor;
  const dependency = item.dependencies.find(entry => !entry.acceptanceSatisfied);
  const target = item.waitingTask?.taskId ?? (item.responsible.kind === "task" ? item.responsible.id : null) ??
    (waitingFor?.kind === "task" ? waitingFor.id : null) ?? (item.phase === "blocked" ? dependency?.taskId : null);
  if (target && item.reader?.kind !== "followed" && item.waitingTask?.state !== "done" && item.waitingTask?.state !== "cancelled")
    return { kind: "task", id: target, nextCheckAt: futureAt };
  if (current?.decision === "waiting" && current.waitingOn?.kind === "task" && current.waitingOn.id)
    return { kind: "task", id: current.waitingOn.id, nextCheckAt: futureAt };
  return futureAt ? { kind: "time", at: futureAt } : null;
}

export type DailyWork = { item: LeaderWorkTask; wait: WorkWait | null; verified: boolean; timing?: TaskTimingView | null;
  followUp?: TaskAttentionFollowUp | null | undefined };

export function milestoneStatus(stage: StageProjectionStage, rows: readonly DailyWork[], complete: boolean) {
  if (stage.status === "achieved") return "已达成";
  const { closed, total } = stage.tasks;
  if (total > 0 && closed === total || complete && rows.length > 0 &&
    rows.every(({ item, wait }) => item.delivery?.technicalResult === "passed" && item.reader?.kind === "followed" && wait?.kind === "task"))
    return "做完，等回看";
  if (total === 0 || (complete && rows.length > 0 && rows.every(({ item, wait }) => !wait &&
    (item.phase === "unassigned" || item.phase === "ready") && item.assignment?.state !== "accepted")))
    return "没人接";
  return !complete && !rows.length ? "状态未登记" : "在做";
}
