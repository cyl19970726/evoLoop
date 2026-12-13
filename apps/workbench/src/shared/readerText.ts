// A recorded text as the reader reads it on every page: Markdown marks, links, record ids and commit hashes taken off, documented status
// values in the reader's words, and the team's working identities (dev-check, requirements…) by what they do. One set of rules for 今天,
// the task list and the task page, so the first sentence of a registration or a return reads the same on all three. Pure.
import { stageStatusLabel } from "@evoloop/contracts/stage-projection";
import { plainNames } from "./actorNames";
import { observationResultLabel, phaseStatus, taskStateStatus } from "./taskStatus";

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

/** Markdown marks taken off one line so it reads as a sentence: emphasis, code ticks, links (the words stay), stray escapes. */
export function plainLine(text: string): string {
  return text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1$2").replace(/`([^`]+)`/g, "$1").replace(/\\([*_`[\]()#>~-])/g, "$1").replace(/\s+/g, " ").trim();
}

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

/** reportText with the team's working identities said by what they do (shared/actorNames.ts), and model names taken off. */
export function todayText(value: string | null | undefined): string {
  return plainNames(reportText(value))
    .replace(/(?<![\w-])(?:gpt|claude)-[a-z0-9.-]+/giu, "")
    .replace(/\s+·\s*(?=$|[，。])/gu, "").trim();
}

/** An account said in words, or null when it has no reader-facing name. */
export function todayActor(account: string | null | undefined): string | null {
  const name = todayText(account);
  return /\p{Script=Han}/u.test(name) ? name : null;
}

/** The first sentence of a recorded text (a registration's evidence, a reason), read by todayText: the one rule every page uses. */
export function firstReportSentence(text: string | null | undefined): string {
  return firstVisibleSentence(todayText(text));
}

export function firstVisibleSentence(text: string): string {
  return text.split(/(?<=[。！？])\s*|(?<=[.!?])\s+/u, 1)[0] ?? "";
}

/**
 * The first sentence of a reason (a return, a closure), with its closing mark taken off. A leading “打回原因：” / “退回原因：” label is the
 * label, not the reason: it goes and what follows it stays.
 */
export function reasonSentence(text: string | null | undefined): string {
  return firstReportSentence((text ?? "").replace(/^\s*(?:打回|退回)原因\s*[:：]\s*/u, "")).replace(/[。.！!？?]+$/u, "");
}

/** The first line of a return is for the reader. Details on the following lines belong to the original record. */
export function returnReasonSentence(text: string | null | undefined): string {
  const reason = (text ?? "").trim().replace(/^(?:打回|退回)原因\s*[:：]\s*/u, "");
  return reasonSentence(reason.split(/\r?\n/u, 1)[0]);
}

/** Why a Task was sent back, from the acceptance observation that did it: its reason, else its evidence. */
export function returnReason(observations: readonly { id: string; result: string; reason?: string | null; evidence?: string | null }[] | null | undefined,
  observationId: string | null | undefined): string {
  const record = observations?.find(observation => observation.id === observationId && observation.result !== "used");
  return returnReasonSentence(record?.reason?.trim() || record?.evidence) || "退回原因暂未读回";
}
