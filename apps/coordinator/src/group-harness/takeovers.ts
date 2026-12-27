// Takeovers and the practice book (docs/architecture/group-assistant-harness.md §5.2–5.3): which owner messages count as a takeover, the notice
// the group assistant gets, what an acceptable answer is, and the text every Turn of a group assistant starts with. Pure functions.
import type { DetectedTakeover, Practice, Takeover, UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import type { GroupHarnessEntry } from "./configuration.js";
import type { TurnFacts } from "./recognize.js";

const oneLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
const clip = (text: string, max: number): string => text.length > max ? `${text.slice(0, max - 1)}…` : text;

/**
 * The owner messages of this Turn that carry a takeover signal. Only senders listed for the group count, by their exact identifier; the
 * identifier is replaced by its label here and never stored. The first signal in configuration order names the message's category.
 */
export function detectTakeovers(entry: GroupHarnessEntry, turn: UnobservedGroupTurn, facts: TurnFacts, observedAt: string): DetectedTakeover[] {
  const owners = new Map((entry.groups.find(g => g.groupId === turn.groupId)?.owners ?? []).map(o => [o.senderId, o.label]));
  if (!owners.size) return [];
  const found: DetectedTakeover[] = [];
  for (const event of facts.incoming) {
    const label = event.sender ? owners.get(event.sender) : undefined;
    if (!label) continue;
    const text = oneLine(event.text);
    const signal = entry.takeover.signals.find(s => text.includes(s.text));
    if (!signal) continue;
    found.push({ groupId: turn.groupId, sessionId: turn.sessionId, turnId: turn.turnId, eventCursor: event.cursor, senderLabel: label, signal: signal.text,
      category: signal.category, excerpt: clip(text, 200), observedAt });
  }
  return found;
}

const categoryText = { ask: "追问", correct: "纠正", do: "亲手做" } as const;

/** The message the group assistant gets as soon as a takeover is saved. */
export function takeoverNotice(t: Pick<Takeover, "takeoverId" | "senderLabel" | "category" | "excerpt" | "observedAt" | "groupLabel">): string {
  return [
    `【补位】${t.senderLabel} 在${t.groupLabel ? `「${t.groupLabel}」` : "本群"}${categoryText[t.category]}：「${t.excerpt}」（${t.observedAt}）。`,
    "这说明本该你自己发现或办完的事，由负责人补上了。本轮先照负责人说的办，再回答根因：哪条规则、哪条做法或缺了什么让你这样做；能定成做法的当轮写进做法本。",
    `evoloop group takeover answer ${t.takeoverId} --cause "<根因>" --practice "<以后照此办的做法>"`,
    `或者：evoloop group takeover answer ${t.takeoverId} --cause "<根因>" --no-practice "<为什么不需要新做法>"`,
    "只写“加强”“注意”“及时”“持续关注”而没有做法的回答会被拒绝。没回答之前，这条补位每轮都会出现在你的上下文里，复盘也会读到。",
  ].join("\n");
}

/** Words that alone are no change (the review's rule: a finding without a change is rewritten). */
export const HOLLOW_WORDS = ["加强", "注意", "及时", "持续关注", "重视", "提高意识"] as const;
export interface AnswerInput { cause: string; practice?: { text: string; keywords?: string[] | undefined } | undefined; noPracticeReason?: string | undefined }
/** Why an answer cannot be saved, or null. */
export function answerProblem(input: AnswerInput): { code: string; message: string } | null {
  const cause = oneLine(input.cause ?? "");
  if (cause.length < 8) return { code: "TAKEOVER_CAUSE_TOO_SHORT", message: "根因要写到能改的东西：哪条规则、哪条做法或缺了什么（至少 8 个字）。" };
  const practice = input.practice ? oneLine(input.practice.text) : "";
  const reason = input.noPracticeReason ? oneLine(input.noPracticeReason) : "";
  if (!!practice === !!reason) return { code: "TAKEOVER_CHANGE_REQUIRED", message: "写 --practice（以后照此办的做法）或 --no-practice（为什么不需要），二选一。" };
  if (!practice && HOLLOW_WORDS.some(word => cause.includes(word)))
    return { code: "TAKEOVER_HOLLOW_CAUSE", message: `根因里只有“${HOLLOW_WORDS.filter(word => cause.includes(word)).join("”“")}”这类话而没有做法，等于没改；写一条做法，或把根因写到具体的规则和步骤。` };
  return null;
}

/**
 * The harness part of a group assistant's Turn context: its practice book and its unanswered takeovers, within `budget` characters (the stored
 * Turn context has a fixed limit shared with the Role context). Newest practices first; whatever does not fit is counted and pointed to.
 */
export function groupContext(input: { groupLabel: string; groupId?: string | undefined; practices: readonly Practice[]; openTakeovers: readonly Takeover[]; extra?: readonly string[]; budget: number }): string | null {
  if (input.budget < 200) return null;
  const head = `【群助手 harness · ${clip(oneLine(input.groupLabel), 40)}${input.groupId ? ` · 群 ID ${input.groupId}` : ""}】`;
  const takeoverLines = input.openTakeovers.map(t => `- ${t.takeoverId}：${t.senderLabel}${categoryText[t.category]}「${clip(t.excerpt, 60)}」→ 本轮回应：evoloop group takeover answer ${t.takeoverId} --cause … (--practice … | --no-practice …)`);
  const practiceLines = input.practices.map((p, i) => `${i + 1}. ${clip(oneLine(p.text), 200)}${p.groupId ? "" : "（全部群）"}`);
  const sections: string[] = [head];
  let used = head.length;
  const add = (line: string): boolean => { if (used + line.length + 1 > input.budget) return false; sections.push(line); used += line.length + 1; return true; };
  if (takeoverLines.length) {
    add(`待回应的补位（${takeoverLines.length}）：`);
    const rest = (left: number) => `- 另有 ${left} 条：evoloop group takeovers${input.groupId ? ` --group ${input.groupId}` : ""} --state open`;
    for (const [i, line] of takeoverLines.entries()) {
      // The line that says there are more keeps its room.
      const left = takeoverLines.length - i;
      if (used + line.length + 1 + (left > 1 ? rest(left - 1).length + 1 : 0) > input.budget || !add(line)) { add(rest(left)); break; }
    }
  }
  for (const line of input.extra ?? []) add(line);
  if (practiceLines.length) {
    add(`本群做法本（${practiceLines.length} 条，最新在前；照办，不再问已定的事）：`);
    for (const [i, line] of practiceLines.entries()) if (!add(line)) { add(`另有 ${practiceLines.length - i} 条：evoloop group practices`); break; }
  }
  return sections.length > 1 ? sections.join("\n") : null;
}
