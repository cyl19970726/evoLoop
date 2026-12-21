// What the 今天 page says about dates, briefs and the kinds of things waiting for the person (docs/frontend/pages/overview.md,
// step 5 of the implementation order in docs/frontend/core-layout-design.md). Pure, tested without React (today-presentation.test.ts).
// A brief is a document of the kind `brief` whose title carries its day ("每日简报 2026-11-23"); nothing here writes or invents one.
import type { SessionQuestion } from "@evoloop/contracts/decision-requests";
import type { IconName, Tone } from "@evoloop/ui";
import { dayKeyOf, dayNumberOf, shortDate } from "../../shared/dayTime";
import { readerName } from "../../shared/readerNames";
import { plainLine, todayText } from "../../shared/readerText";
import { phaseStatus } from "../../shared/taskStatus";
import { waitingAnchor } from "../../shared/routes";

const dayMs = 86_400_000;

export { dayKeyOf, dayNumberOf, shortDate, shortWhen } from "../../shared/dayTime";

const readerTerms: Readonly<Record<string, string>> = {
  Leader: readerName("Leader"),
  User: readerName("User · 独立体验"),
  PR: "合并请求",
  "PR merge": "合入",
  "PR merge 不进去": "合并请求无法合入",
  CI: "自动检查",
  Task: "任务",
  Skill: "技能",
  protocol_error: "协议错误",
  unknown: phaseStatus.unknown.label,
};
const readerTermsPattern = String.raw`PR(?:\s+merge(?:\s+不进去)?|\s*#\d+)?|Leader(?!\s+总览)|User|CI|Task|Skill|protocol_error|unknown`;
// Match prose terms outside file names and paths. Fold spaces next to the Chinese replacement.
const readerTerm = new RegExp(
  String.raw`(?<![\w./-])(?:(?<=\p{Script=Han})\s+)?(${readerTermsPattern})(?![\w/-]|\.[\w])(?:\s+(?=\p{Script=Han}))?`,
  "gu",
);

/** Display only. The caller keeps the Task or observation link to its full original text. */
export function todayReaderText(value: string | null | undefined): string {
  return todayText(value)
    .replace(/(?:\bCodex\s+)?会话\s*第\s*\d+\s*行/gu, "会话记录")
    .replace(/^#\d+\s+(?=(?:发布|合入)后)/u, "")
    .replace(/([（(])#\d+\s*(?=(?:补登记|后续)[）)])/gu, "$1")
    .replace(/(?<=原)\s*#\d+(?=\s*(?:已|仍|尚|的|[；。]))/gu, "改动")
    .replace(readerTerm,
      (_, term: string) => readerTerms[term.replace(/\s+/gu, " ").replace(/\s*#\d+$/u, "")] ?? term)
    .replace(/\s+(?=[，。！？；])/gu, "").trim();
}

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
/** 周六 for a day key; "" when the key is not a date. */
export function weekdayOf(key: string): string {
  const day = dayNumberOf(key);
  return day === null ? "" : weekdays[new Date(day * dayMs).getUTCDay()]!;
}

/** `11.28` for the page header and `11-28` for lists; "" when the key is not a date. */
export const dotDate = (key: string): string => dayNumberOf(key) === null ? "" : `${key.slice(5, 7)}.${key.slice(8, 10)}`;

/** 今天, 昨天, the weekday within the last week, else the date; a day after today is written as its date. */
export function dayLabel(key: string, todayKey: string): string {
  const day = dayNumberOf(key), today = dayNumberOf(todayKey);
  if (day === null || today === null) return shortDate(key) || "日期未读到";
  const ago = today - day;
  return ago === 0 ? "今天" : ago === 1 ? "昨天" : ago >= 2 && ago <= 6 ? weekdayOf(key) : shortDate(key);
}

/** "3 天前" for a brief that is not today's; "" for today, a later day or an unreadable date. */
export function daysAgoText(key: string, todayKey: string): string {
  const day = dayNumberOf(key), today = dayNumberOf(todayKey);
  if (day === null || today === null || today - day <= 0) return "";
  return today - day === 1 ? "昨天" : `${today - day} 天前`;
}

export interface BriefDocument { id: string; title: string; updatedAt?: string | undefined }
export interface BriefEntry { id: string; title: string; dayKey: string | null; updatedAt: string | null }

/**
 * The day a brief is about: the date written in its title; a brief whose title carries none takes the day its current revision was made
 * (in the reader's time zone). Null when neither can be read: such a brief is listed last and never taken for today's.
 */
export function briefDayKey(doc: BriefDocument): string | null {
  const written = /(\d{4}-\d{2}-\d{2})/.exec(doc.title)?.[1];
  if (written && dayNumberOf(written) !== null) return written;
  const at = doc.updatedAt ? new Date(doc.updatedAt) : null;
  return at && !Number.isNaN(at.getTime()) ? dayKeyOf(at) : null;
}

export interface BriefShelf {
  /** The brief of the reader's own day, or null: an older brief is never shown as today's. */
  today: BriefEntry | null;
  /** Every other brief, newest day first (a brief dated after today sorts by its date like the rest). */
  earlier: BriefEntry[];
  /** The newest brief that is not today's: what "最近一份" points at when today has none. */
  latest: BriefEntry | null;
}

/** Today's brief and the rest by day. Two briefs of one day keep the later revision first. */
export function briefShelf(docs: readonly BriefDocument[], todayKey: string): BriefShelf {
  const entries = docs.map((doc): BriefEntry => ({ id: doc.id, title: doc.title, dayKey: briefDayKey(doc), updatedAt: doc.updatedAt ?? null }));
  const stamp = (entry: BriefEntry) => { const at = entry.updatedAt ? Date.parse(entry.updatedAt) : NaN; return Number.isFinite(at) ? at : 0; };
  entries.sort((a, b) => (dayNumberOf(b.dayKey) ?? -Infinity) - (dayNumberOf(a.dayKey) ?? -Infinity) || stamp(b) - stamp(a) || a.id.localeCompare(b.id));
  const today = entries.find(entry => entry.dayKey === todayKey) ?? null;
  const earlier = entries.filter(entry => entry !== today);
  const todayNumber = dayNumberOf(todayKey);
  const latest = earlier.find(entry => { const day = dayNumberOf(entry.dayKey); return day !== null && todayNumber !== null && day < todayNumber; }) ?? null;
  return { today, earlier, latest };
}

/** How many earlier briefs the inner rail lists before "更早的简报". */
export const railBriefLimit = 6;

export interface BriefSection { heading: string; points: string[] }
export interface BriefDigest {
  /** The brief's own second-level headings with the list items (or paragraphs) under each, in order. */
  sections: BriefSection[];
  /** Paragraphs and list items before the first heading. */
  lead: string[];
}

export { plainLine } from "../../shared/readerText";

/**
 * The outline of a brief for the first screen: its own headings and the first-level points under each. Only what the document says, in its
 * order; nothing is ranked, merged or summarised. A point is a first-level list item, or a paragraph: what is indented under a list item (a
 * nested item, a continuation line) belongs to that item and is not counted again. Fenced code, rules, tables, quotes and HTML lines are not
 * points. Both ways of writing a heading are read (`## 标题`, and a line underlined with `---`). A document with no second-level heading gives
 * its lead only.
 */
export function briefDigest(source: string | null | undefined): BriefDigest {
  const sections: BriefSection[] = [], lead: string[] = [];
  let fenced = false, inItem = false, paragraph: string[] = [];
  // Points go under the section opened last, or to the lead before the first one.
  const points = () => sections.length ? sections[sections.length - 1]!.points : lead;
  const flush = () => {
    const text = plainLine(paragraph.join(" ")); paragraph = [];
    if (text) points().push(text);
  };
  const open = (heading: string) => { sections.push({ heading: plainLine(heading), points: [] }); };
  for (const raw of (source ?? "").split(/\r?\n/)) {
    // A fence indented under a list item belongs to the item: the text after it stays the item's own.
    if (/^\s*(```|~~~)/.test(raw)) { flush(); fenced = !fenced; if (!(inItem && /^\s/.test(raw))) inItem = false; continue; }
    if (fenced) continue;
    // Indented under a list item: a nested item or the item's own continuation.
    if (inItem && /^\s+\S/.test(raw)) continue;
    if (!raw.trim()) { flush(); continue; }
    // Four spaces (or a tab) outside a paragraph and an item is an indented code block, not text; inside a paragraph it is only a continuation.
    if (!paragraph.length && /^( {4}|\t)/.test(raw)) continue;
    // A line of = or - under a paragraph makes that paragraph a heading (first and second level).
    if (paragraph.length && /^\s{0,3}=+\s*$/.test(raw)) { paragraph = []; inItem = false; continue; }
    if (paragraph.length && /^\s{0,3}-{2,}\s*$/.test(raw)) { const heading = paragraph.join(" "); paragraph = []; open(heading); inItem = false; continue; }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    if (heading) {
      flush(); inItem = false;
      if (heading[1]!.length === 2) open(heading[2]!);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(raw)) { flush(); inItem = false; continue; }
    const item = /^([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    if (item) { flush(); inItem = true; const text = plainLine(item[2]!); if (text) points().push(text); continue; }
    inItem = false;
    if (/^\s*(>|\||<)/.test(raw)) { flush(); continue; }
    paragraph.push(raw.trim());
  }
  flush();
  return { sections: sections.filter(section => section.heading), lead };
}

/** How many rows of a brief the first screen shows. */
export const briefRowLimit = 3;

export interface BriefRow { key: string; title: string; text: string | null; count: number | null; icon: IconName; tone: Tone }

const sectionLooks: ReadonlyArray<{ test: RegExp; icon: IconName; tone: Tone }> = [
  { test: /你|使用者/, icon: "person", tone: "rose" },
  { test: /昨天|上线|发布|进展|完成|交付|决定/, icon: "trend", tone: "blue" },
  { test: /队伍|团队|用量|分工|职责|智能体/, icon: "team", tone: "violet" },
  { test: /里程碑|目标|方向|风险/, icon: "compass", tone: "amber" },
];
const fallbackTones: readonly Tone[] = ["blue", "amber", "violet"];

/**
 * The rows of 今日简报 on the first screen: one per section of the brief (its heading, its first point and how many points it has), three at
 * most; a brief without sections shows its first paragraphs. The icon follows a word in the heading and is decoration only.
 */
export function briefRows(digest: BriefDigest, limit = briefRowLimit): BriefRow[] {
  if (digest.sections.length) return digest.sections.slice(0, limit).map((section, index) => {
    const look = sectionLooks.find(item => item.test.test(section.heading));
    return { key: `section:${index}`, title: section.heading, text: section.points[0] ?? null, count: section.points.length || null,
      icon: look?.icon ?? "lines", tone: look?.tone ?? fallbackTones[index % fallbackTones.length]! };
  });
  return digest.lead.slice(0, limit).map((text, index) => ({ key: `lead:${index}`, title: text, text: null, count: null, icon: "document" as const, tone: fallbackTones[index % fallbackTones.length]! }));
}

/** What the first screen leaves out of a brief, said as a number; null when everything is shown. */
export function briefRestText(digest: BriefDigest, limit = briefRowLimit): string | null {
  const total = digest.sections.length || digest.lead.length;
  return total > limit ? `还有 ${total - limit} ${digest.sections.length ? "节" : "段"}，在全文里` : null;
}

/** The kinds of 等你处理的, in the order the page lists them. The first six are the parts of the count on 今天; `operation` is the unconfirmed receipts added to it. */
export const waitingKinds = ["runtime", "decision", "acceptance", "delivery", "impact", "usage", "operation"] as const;
export type WaitingKind = typeof waitingKinds[number];

export const waitingKindLabel: Record<WaitingKind, string> = {
  runtime: "只有你能办的运行问题", decision: "待我决定", acceptance: "待我验收", delivery: "等我使用的交付", impact: "依据变化",
  usage: "用量与上下文告警", operation: "结果未知的操作",
};

/** Each kind's icon and colour, as on the design canvas (待我验收 teal shield, 待我决定 violet branch, a question amber, 结果未知 red). */
export const waitingKindLook: Record<WaitingKind, { icon: IconName; tone: Tone }> = {
  runtime: { icon: "warning", tone: "blocked" }, decision: { icon: "branch", tone: "violet" }, acceptance: { icon: "shield-check", tone: "teal" },
  delivery: { icon: "box", tone: "blue" }, impact: { icon: "cycle", tone: "orange" }, usage: { icon: "gauge", tone: "amber" }, operation: { icon: "help", tone: "blocked" },
};

/** A decision that is a question put to the person reads as a question; a proposal keeps the branch. */
export function decisionLook(kind: "role_proposal" | "stage_proposal" | "task_question" | "decision_request"): { icon: IconName; tone: Tone } {
  return kind === "task_question" || kind === "decision_request" ? { icon: "message-question", tone: "amber" } : waitingKindLook.decision;
}

/**
 * A question an agent's Turn is waiting on (decisions-for-me `sessionQuestions`), as one row of 待我决定: the sentence it asks is the title, its
 * choices are the detail. It is answered on the agent's own page, where the answer card is; the row only leads there.
 */
export function sessionQuestionText(item: Pick<SessionQuestion, "title" | "detail" | "questions">): { title: string; choices: string } {
  const first = item.questions[0];
  const title = (first?.question || item.detail || item.title).trim() || "智能体在等你回答";
  const more = item.questions.length > 1 ? `；共 ${item.questions.length} 个问题` : "";
  const labels = first?.options?.map(option => option.label) ?? [];
  const choices = labels.length ? `可选：${[...labels, ...(first?.isOther ? ["其他"] : [])].join("、")}` : "直接写答案";
  return { title, choices: `${choices}${more}` };
}

/** The anchor of the list, and of the first row of a kind (`/inbox#inbox-runtime` and `#inbox-usage` open these now: shared/routes.ts, legacyInboxAddress). */
export { waitingAnchor } from "../../shared/routes";
export const waitingKindAnchor = (kind: WaitingKind) => `${waitingAnchor}-${kind}`;

/** How many rows the list shows before "还有 K 项" (which opens the rest in place). */
export const waitingRowLimit = 8;
/** On a phone (below 760px) the list shows this many rows, then 还有 N 件; the rows are short there. */
export const waitingPhoneRowLimit = 3;

export interface WaitingPart { kind: WaitingKind; count: number | undefined; failed: boolean; incomplete?: boolean }
export interface WaitingTotal {
  /** Rows on the page now. */
  listed: number;
  /** True when every kind was read whole: only then `listed` is the number that waits. */
  settled: boolean;
  /** Kinds whose read failed, by label. */
  failed: string[];
  /** Of those, the kinds whose rows on the page are the answer from before the failed reread: shown, and to be checked. */
  stale: string[];
  /** Kinds read and empty, by label: folded into one line. */
  empty: string[];
  /** Still being read for the first time. */
  reading: boolean;
}

/** The number beside 等你处理的: the rows of every kind, and whether that number can be trusted as the whole. */
export function waitingTotal(parts: readonly WaitingPart[]): WaitingTotal {
  const failed = parts.filter(part => part.failed).map(part => waitingKindLabel[part.kind]);
  const reading = parts.some(part => part.count === undefined && !part.failed);
  const listed = parts.reduce((sum, part) => sum + (part.count ?? 0), 0);
  const empty = parts.filter(part => !part.failed && !part.incomplete && part.count === 0).map(part => waitingKindLabel[part.kind]);
  const stale = parts.filter(part => part.failed && (part.count ?? 0) > 0).map(part => waitingKindLabel[part.kind]);
  return { listed, settled: !failed.length && !reading && !parts.some(part => part.incomplete), failed, stale, empty, reading };
}

/** "4", "至少 4" while a kind is unread or not read whole, or 待核对 when nothing can be counted. */
export function waitingCountText(total: WaitingTotal): string {
  if (total.settled) return String(total.listed);
  return total.listed > 0 ? `至少 ${total.listed}` : "待核对";
}
