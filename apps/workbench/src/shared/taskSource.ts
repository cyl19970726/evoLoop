// How a Task came about, in the reader's words: one rule for 今天 (features/overview), the task list and the task page (features/workflow), so a
// Task is 你提的, 定时到点 or 会话发现 the same on all three, and the same for every member who opens it. Pure, but for the hook at the end that
// reads the member list every page shares.
import type { ProjectMembersView } from "@evoloop/contracts/project-configuration";
import type { Tone } from "@evoloop/ui";
import { useProjectMembers } from "./projectConfiguration";
import { firstReportSentence } from "./readerText";

export type OriginKind = "schedule" | "owner" | "session" | "unread";
export const originLabels: Readonly<Record<OriginKind | "returned", string>> = {
  schedule: "定时到点", owner: "你提的", session: "会话发现", returned: "验收退回", unread: "来源未读回",
};
/** The chip colour for each kind, the same on 今天, the task list and the task page. */
export const originTones: Readonly<Record<OriginKind | "returned", Tone>> = { schedule: "sky", owner: "violet", session: "teal", returned: "waiting", unread: "idle" };

/** What the rule looks at: the schedule that produced the Task, its timing, its registration text and who registered it. */
export interface OriginFacts {
  detail: { proposal?: { evidence?: string | null } | null } | undefined;
  origin?: unknown;
  timing?: { executeAtUtc?: string | null } | null | undefined;
  /** Who registered the first revision: undefined while not read (or the read failed), null when the record has none. */
  author?: string | null | undefined;
}

/** Whether an account is a person (true), a session or other agent (false), or cannot be told yet (null: the member list is not read). */
export type HumanCheck = (actorId: string) => boolean | null;

/** The project's members as a HumanCheck: a person is a member whose identity kind is human. */
export function humanCheck(view: ProjectMembersView | undefined): HumanCheck {
  if (view?.status !== "available") return () => null;
  const kinds = new Map(view.items.map(member => [member.actorId, member.identityKind]));
  return actorId => kinds.get(actorId) === "human";
}

/**
 * A schedule produced it; a person asked for it (a human member registered it, or its registration starts with 使用者); or a session registered
 * what it found. Whose page it is does not matter. What is not read yet (the record, its registrant, the member list) is 来源未读回, never a guess.
 */
export function originKind(facts: OriginFacts | undefined, isHuman: HumanCheck): OriginKind {
  if (facts?.origin || facts?.timing?.executeAtUtc) return "schedule";
  if (!facts?.detail) return "unread";
  if (/^使用者/u.test(firstReportSentence(facts.detail.proposal?.evidence))) return "owner";
  if (facts.author === undefined) return "unread";
  if (facts.author === null || !facts.author.trim()) return "session";
  const human = isHuman(facts.author);
  return human === null ? "unread" : human ? "owner" : "session";
}

/** The member list every page reads (one query), as a HumanCheck. */
export function useHumanCheck(projectId: string, enabled = true): HumanCheck {
  return humanCheck(useProjectMembers(projectId, { enabled }).data);
}
