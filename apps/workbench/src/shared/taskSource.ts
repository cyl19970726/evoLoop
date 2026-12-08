// How a Task came about, in the reader's words: one rule for 今天 (features/overview) and the task page (features/workflow), so a Task is
// 你提的, 定时到点 or 会话发现 the same on both. Pure: each page passes the facts it already read.
import type { Tone } from "@evoloop/ui";

export type OriginKind = "schedule" | "owner" | "session" | "unread";
export const originLabels: Readonly<Record<OriginKind | "returned", string>> = {
  schedule: "定时到点", owner: "你提的", session: "会话发现", returned: "验收退回", unread: "来源未读回",
};
/** The chip colour for each kind, the same on 今天 and the task list. */
export const originTones: Readonly<Record<OriginKind | "returned", Tone>> = { schedule: "sky", owner: "violet", session: "teal", returned: "waiting", unread: "idle" };

/** What the rule looks at: the schedule that produced the Task, its timing, its registration text and who registered it. */
export interface OriginFacts {
  detail: { proposal?: { evidence?: string | null } | null } | undefined;
  origin?: unknown;
  timing?: { executeAtUtc?: string | null } | null | undefined;
  author?: string | null | undefined;
}

/** The registration's first sentence with Markdown marks, links and record ids taken off, and the `user` identity in the reader's word. */
export function originSentence(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/https?:\/\/[^\s。，；）]+/gu, "")
    .replace(/(?:\b(?:task|document|delivery|run):)?\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/`/g, "")
    .replace(/(?<![\w-])user(?![\w-])/giu, "使用者")
    .replace(/\s+/gu, " ").trim()
    .split(/(?<=[。！？])\s*|(?<=[.!?])\s+/u, 1)[0] ?? "";
}

/**
 * A schedule produced it, the reader asked for it (they registered it, or its registration starts with 使用者), or a session registered what it
 * found. `sentence` reads the registration's first sentence; 今天 passes its own report wording, which reads the same marks off.
 */
export function originKind(facts: OriginFacts | undefined, me: string, sentence: (text: string | null | undefined) => string = originSentence): OriginKind {
  if (facts?.origin || facts?.timing?.executeAtUtc) return "schedule";
  if (!facts?.detail) return "unread";
  return facts.author === me || /^使用者/u.test(sentence(facts.detail.proposal?.evidence)) ? "owner" : "session";
}
