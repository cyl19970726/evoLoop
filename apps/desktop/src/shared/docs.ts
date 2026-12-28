/**
 * 文档 (canvas boards 44, 45): the documents of the project under the tabs they are read by, and what a card shows of one. The tabs are not the
 * stored kinds: 日报 is a report that says its day, 报告 only one that was formally put out, and a Task's own text is on none of them.
 * 手册 holds the documents the project keeps as rules (`task-methods`), and one that is there is on no other tab.
 */
import type { Document, DocumentKind, DocumentStatus } from "@evoloop/contracts";
import { clockTime, dayOf, midnightOf, type Zone } from "./day";
import { fitted, type Pointed } from "./pointed";

export const docTabs = [["daily", "日报"], ["spec", "方案"], ["review", "复盘"], ["report", "报告"], ["talk", "讨论"], ["manual", "手册"], ["other", "其他"]] as const;
export type DocTab = (typeof docTabs)[number][0];

export interface DocRow {
  id: string; title: string; kind: DocumentKind | null; status: DocumentStatus;
  /** The current revision: what is shown. */
  revisionId: string;
  /** The one that was put out; null: none was. */
  adoptedRevisionId: string | null;
  updatedAt: string | null;
  /** `YYYY-MM-DD`: of which day it is the daily report. */
  reportDay: string | null;
  /** On 手册 only: a rule that could not be read, and why. No version of it stands in for the one that counts. */
  unread?: string;
  /** `unread` is what the service said of the rule, not a read that failed here: it holds while the rules cannot be asked again. */
  said?: true;
}
export const rowOf = (document: Document): DocRow => ({ id: document.id, title: document.title, kind: document.kind, status: document.status,
  revisionId: document.currentRevisionId, adoptedRevisionId: document.adoptedRevisionId, updatedAt: document.updatedAt ?? null, reportDay: document.reportDay ?? null });

export interface DocShelf {
  tabs: Record<DocTab, DocRow[]>;
  /** Not read to the end: how many are in these is not known. */
  more: DocTab[];
  /** There is a report of some kind, also one that was not formally put out or was handed in: 报告 has its 看全部. */
  anyReport: boolean;
  /** The service is from before it could list what says no kind: none of those is under 其他. */
  unkindedUnread?: true;
  /** Which documents are rules, or one of them, could not be read just now: it is read again. */
  manualUnread?: true;
  /** Which documents are rules was never heard: one of them may stand on another tab, at the words last written. The page says so. */
  manualUnknown?: true;
}
export interface DocFound { items: DocRow[]; nextCursor: string | null }

/** What is said beside a document whose words, as they are shown, were not put out: a revision written after the one that was leaves it `published`. */
export const markOf = (of: Pick<DocRow, "status" | "revisionId" | "adoptedRevisionId" | "unread">): "草稿" | "改稿未发" | null =>
  of.unread !== undefined ? null : of.status === "draft" ? "草稿" : of.adoptedRevisionId !== null && of.adoptedRevisionId !== of.revisionId ? "改稿未发" : null;

/**
 * Which version of a document is read: the last one written; of a rule, the one that counts, where one does (what was written after it is not yet
 * how things are done).
 */
export const versionRead = <T>(detail: { current: T; adopted?: T | null }, rule: boolean): T => rule ? detail.adopted ?? detail.current : detail.current;

/** What is left of a list once those on 手册 are taken out: each document is in one place. */
export const notRules = <T extends { id: string }>(rows: readonly T[], manual: ReadonlyArray<{ id: string }>): T[] => rows.filter(row => !manual.some(rule => rule.id === row.id));

/** Which tab a document is read under, by name: for a list that holds several kinds. */
export const tabNameOf = (row: Pick<DocRow, "id" | "kind" | "reportDay">, manual: ReadonlyArray<{ id: string }> = []): string => docTabs.find(([tab]) => tab === (manual.some(rule => rule.id === row.id) ? "manual" : row.reportDay ? "daily"
  : row.kind === "spec" ? "spec" : row.kind === "organization_review" ? "review" : row.kind === "report" ? "report" : row.kind === "discussion" || row.kind === "issue" ? "talk" : "other"))![1];

/** What stands beside an opened document: the ones under the same tab. Null: it is under none (found by search, or among 看全部). */
export function sameKind(shelf: DocShelf, id: string): { tab: DocTab; name: string; rows: DocRow[]; /** Not read to the end. */ more: boolean } | null {
  const found = docTabs.find(([tab]) => shelf.tabs[tab].some(row => row.id === id));
  return found ? { tab: found[0], name: found[1], rows: shelf.tabs[found[0]], more: shelf.more.includes(found[0]) } : null;
}

/** Words marked in a document, with the revision they were marked in: it may have been written anew before they are sent. */
export interface Marked { words: string; revisionId: string }

/** What goes at the head of words said about a document (shared/pointed): which one, which revision, and the words that were marked. */
export const aboutDocument = (document: { id: string; title: string }, revisionId: string, marked: Marked | null): Pointed =>
  fitted({ kind: "doc", label: document.title, where: [`文档 ${document.id}，版本 ${marked?.revisionId ?? revisionId}`], quote: marked?.words.trim() ?? "" });

/** A sentence put into the box by a press: after what is written there, and not a second time. */
export function takenWith(written: string, sentence: string): string {
  const words = written.trimEnd();
  return words.includes(sentence) ? written : words ? `${words}\n${sentence}` : sentence;
}

/** A tab with nothing in it is not drawn. 其他 is, beside others, when there is something to say about what it could not list. */
export function tabsShown(shelf: DocShelf): DocTab[] {
  const filled = docTabs.map(([tab]) => tab).filter(tab => shelf.tabs[tab].length > 0 || tab === "report" && shelf.anyReport);
  return shelf.unkindedUnread && filled.length > 0 && !filled.includes("other") ? [...filled, "other"] : filled;
}

/** What a card shows: the document's own first picture or table, else its first lines. Nothing is drawn that the document does not have. */
export type Cover = { kind: "figure" | "table"; markdown: string } | { kind: "lines"; lines: string[] } | { kind: "none" };

const picture = /!\[[^\]]*\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)/;
const divider = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const coverRows = 2, coverLines = 3;

/** The words without the settings block at the top (`---` to `---`), which the page of a rule carries for the service. */
export function withoutSettings(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const end = lines[0]?.trim() === "---" ? lines.findIndex((line, index) => index > 0 && line.trim() === "---") : -1;
  return lines.slice(end + 1).join("\n");
}

/** The lines outside fenced code and the settings block at the top, each with whether it is a heading. */
function proseOf(body: string): Array<{ text: string; heading: boolean }> {
  const lines = withoutSettings(body).split("\n");
  const prose: Array<{ text: string; heading: boolean }> = [];
  let fence: string | null = null;
  for (const line of lines) {
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null; continue; }
    if (mark) { fence = mark; continue; }
    prose.push({ text: line, heading: /^\s{0,3}#{1,6}\s/.test(line) });
  }
  return prose;
}

/** One line of Markdown as the words a reader sees. */
const asWords = (line: string): string => line
  .replace(/<!--[\s\S]*?-->/g, "").replace(/^\s{0,3}#{1,6}\s+/, "").replace(/^\s*(>\s*)+/, "").replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|~~|`)/g, "").replace(/(^|[\s(（])\*([^*\s][^*]*)\*/g, "$1$2")
  .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/, "").trim();

/** A table begins where a row of cells has the dashes under it. */
const tableFrom = (prose: ReadonlyArray<{ text: string }>, index: number): boolean => {
  const next = prose[index + 1]?.text ?? "";
  return prose[index]!.text.includes("|") && next.includes("|") && divider.test(next);
};

/** The words of its first lines, headings left out unless there is nothing else. A table's rows are not words; one that is all there is gives what its columns are called. */
function plainLines(body: string): string[] {
  const prose = proseOf(body), outside: typeof prose = [], columns: string[] = [];
  for (let index = 0; index < prose.length; index += 1) {
    if (!tableFrom(prose, index)) { outside.push(prose[index]!); continue; }
    columns.push(prose[index]!.text.split("|").map(asWords).filter(Boolean).join("，"));
    for (index += 1; prose[index + 1]?.text.includes("|"); index += 1);
  }
  const take = (headings: boolean) => outside.filter(line => headings || !line.heading).map(line => asWords(line.text)).filter(Boolean).slice(0, coverLines);
  return [take(false), take(true), columns.filter(Boolean).slice(0, coverLines)].find(lines => lines.length) ?? [];
}

export const firstWords = (body: string): string => plainLines(body)[0] ?? "";
/** Where a sentence ends: after its mark and what closes round it. The marks of English stand in code, addresses and numbers too: those end one only after a word and before a space or a new one. */
const sentenceEnd = /(?<=[。！？][”’」』）)"]*)(?![。！？!?”’」』）)"])\s*|(?<=[^\s!?][!?]+[”’」』）)"]*)(?:\s+|(?=[\u4e00-\u9fff]))|(?<=[a-z]\.)\s+(?=[A-Z\u4e00-\u9fff])/;
/** Its last sentence: where somebody who was stopped in the middle had got to. The rows of a table are no sentence. */
export const lastWords = (body: string): string =>
  proseOf(body).filter(line => !/^\s*\|/.test(line.text)).map(line => asWords(line.text)).filter(Boolean).at(-1)?.split(sentenceEnd).filter(part => /[\p{L}\p{N}]/u.test(part ?? "")).at(-1)?.trim() ?? "";

/** The body without a first heading that only says the title again: it stands above already. */
export function withoutTitle(body: string, title: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n"), first = lines.findIndex(line => line.trim() !== "");
  if (first < 0 || !/^\s{0,3}#{1,6}\s/.test(lines[first]!) || asWords(lines[first]!) !== title.trim()) return body;
  return lines.slice(first + 1).join("\n");
}

export function coverOf(body: string): Cover {
  const prose = proseOf(body);
  for (let index = 0; index < prose.length; index += 1) {
    const text = prose[index]!.text;
    const figure = picture.exec(text);
    if (figure) return { kind: "figure", markdown: figure[0] };
    if (tableFrom(prose, index)) {
      const rows = [text, prose[index + 1]!.text];
      for (let row = index + 2; row < prose.length && rows.length < coverRows + 2 && prose[row]!.text.includes("|") && prose[row]!.text.trim(); row += 1) rows.push(prose[row]!.text);
      return { kind: "table", markdown: rows.join("\n") };
    }
  }
  const lines = plainLines(body);
  return lines.length ? { kind: "lines", lines } : { kind: "none" };
}

const monthDay = (at: number, zone: string, year: boolean) => new Date(at).toLocaleDateString("zh-CN", { timeZone: zone, ...year && { year: "numeric" }, month: "long", day: "numeric" });

/** When it last changed, as a card says it. Nothing while the zone has not been heard of. */
export function ago(at: string, zone: Zone, now: number = Date.now()): string {
  if (!zone) return "";
  const then = Date.parse(at), passed = now - then;
  if (passed < 60_000) return "刚刚";
  if (passed < 3_600_000) return `${Math.floor(passed / 60_000)} 分钟前`;
  if (dayOf(then, zone) === dayOf(now, zone)) return `${Math.floor(passed / 3_600_000)} 小时前`;
  if (dayOf(then, zone) === dayOf(midnightOf(now, zone).getTime() - 1, zone)) return `昨天 ${clockTime(then, zone)}`;
  return monthDay(then, zone, dayOf(then, zone).slice(0, 4) !== dayOf(now, zone).slice(0, 4));
}

/** `12 月 17 日` of `2026-12-17`, for the rows of earlier daily reports. */
export const dayWords = (day: string): string => `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;
