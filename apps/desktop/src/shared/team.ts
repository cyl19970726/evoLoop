import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { ChatTarget } from "./bridge";

/** One row of 团队 in the sidebar: one resident agent. */
export interface TeamMember {
  /** Stable for this list: the seat, or for a role without one, the role. */
  id: string;
  name: string;
  roleId: string;
  /** Null: there is nobody to talk to yet. */
  chat: ChatTarget | null;
  /** The Session the chat reaches now. */
  sessionId: string | null;
  /** Null: not known. */
  state: ProjectSessionState | null;
  /** All open Sessions of this row, the one above included. */
  sessionIds: string[];
  /** What is wrong with how the engine works in the Session above, when it was last read. Absent when nothing is, or from an older service. */
  troubles?: SessionTrouble[];
  /** When the service asks the model again for what the Session above was told. Absent when nothing waits for that, or from an older service. */
  retryAt?: string;
  /** What the Session above runs on. Absent when the service does not say. */
  runtime?: { provider: "codex" | "claude"; model: string | null };
  /** The one who gives the others their work. */
  lead?: true;
}
/** Whose model that is. One whose name says nothing here is called by it; without a name the engine's own is meant. */
export function vendorOf({ provider, model }: NonNullable<TeamMember["runtime"]>): string {
  const known = ([[/^(gpt|codex|o\d)/i, "ChatGPT"], [/claude|^(opus|sonnet|haiku|fable)/i, "Claude"], [/kimi|moonshot/i, "Kimi"], [/deepseek/i, "DeepSeek"]] as const).find(([name]) => model && name.test(model));
  return known?.[1] ?? model ?? (provider === "codex" ? "ChatGPT" : "Claude");
}
export interface TeamView { members: TeamMember[] }

/** The Sessions that wait for this person: they asked something and it is not answered. */
export function sessionsWaitingForYou(decisions: DecisionsForMe | null): Set<string> {
  const waiting = new Set<string>();
  for (const question of decisions?.sessionQuestions ?? []) waiting.add(question.sessionId);
  for (const item of decisions?.items ?? []) if (item.kind === "decision_request" && item.sessionId) waiting.add(item.sessionId);
  return waiting;
}
/** The questions of running Turns that have something to answer. */
export const askedNow = (decisions: DecisionsForMe) => (decisions.sessionQuestions ?? []).filter(question => question.questions.length > 0);
/** How many things wait for this person: the number beside 今天, and what 今天 draws under 等你. */
export const waitingCount = (decisions: DecisionsForMe): number => decisions.items.length + askedNow(decisions).length;
/** Without the requests whose time has passed: the service settles those by their default. */
export const stillWaiting = (decisions: DecisionsForMe, now: Date): DecisionsForMe =>
  ({ ...decisions, items: decisions.items.filter(item => item.kind !== "decision_request" || !item.expiresAt || Date.parse(item.expiresAt) > now.getTime()) });
