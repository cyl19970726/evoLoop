/**
 * What 文档 is read from: the service's list of documents, by the kinds its tabs stand for (`shared/docs`), and which of them are rules
 * (手册). Metadata only; a body is read when a card or a page shows it.
 */
import type { Document, DocumentDetail, Page } from "@evoloop/contracts";
import type { RuleView } from "@evoloop/contracts/work-rules";
import { projectPath, ServiceError, UnreachableError, type Api } from "./api";
import { notRules, rowOf, type DocFound, type DocRow, type DocShelf, type DocTab } from "../shared/docs";

/** How many pages of 100 are read of one kind before its number is no total any more. */
export const shelfPages = 5;

async function whole(api: Api, projectId: string, query: string): Promise<{ items: Document[]; more: boolean }> {
  const items: Document[] = [];
  let cursor = "", next: string | null = null;
  for (let page = 0; page < shelfPages; page += 1) {
    const answer: Page<Document> = await api.read<Page<Document>>(projectPath(projectId, `/documents?limit=100&${query}${cursor}`));
    items.push(...answer.items); next = answer.nextCursor;
    if (!next) break;
    cursor = `&cursor=${encodeURIComponent(next)}`;
  }
  return { items, more: next !== null };
}

/** The kinds each tab is made of. A draft counts everywhere but in 报告, which is only what was formally put out. */
const sources: ReadonlyArray<readonly [DocTab, readonly string[]]> = [
  ["daily", ["kind=daily_report&status=active"]],
  ["spec", ["kind=spec&status=active"]],
  ["review", ["kind=organization_review&status=active"]],
  ["report", ["kind=other_report&status=published"]],
  ["talk", ["kind=discussion&status=active", "kind=issue&status=active"]],
  ["other", ["kind=brief&status=active", "kind=unkinded&status=active"]],
];
const newestFirst = (a: DocRow, b: DocRow) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || b.id.localeCompare(a.id);

/**
 * Two kinds under one tab, each read up to its own cap: drawn only back to where both are read. What is older than the last one read of a
 * cut-off kind would stand above the ones of it that are not read.
 */
function together(answers: ReadonlyArray<{ items: Document[]; more: boolean }>): DocRow[] {
  if (answers.length === 1) return answers[0]!.items.map(rowOf);
  const reached = answers.flatMap(answer => answer.more ? [answer.items.at(-1)?.updatedAt ?? ""] : []).sort().at(-1) ?? "";
  return answers.flatMap(answer => answer.items).map(rowOf).filter(row => (row.updatedAt ?? "") >= reached).sort(newestFirst);
}

/**
 * The documents the project keeps as rules, as `task-methods` names them and in its order; one that was taken down is not there. A service from
 * before has none. Where the names cannot be read just now, the ones heard last (`before`) are kept: a rule never goes back to being read as
 * any other document. `unread`: the names, or one of the documents, could not be read; `unknown`: the names were never heard.
 */
async function readManual(api: Api, projectId: string, before?: DocShelf): Promise<{ rows: DocRow[]; unread: boolean; unknown: boolean }> {
  let unread = false as boolean;
  const failed = (error: unknown) => {
    if (!(error instanceof ServiceError && error.status === 404)) unread = true;
    return { error: error instanceof ServiceError || error instanceof UnreachableError ? error.failure.message : "没读到。", gone: error instanceof ServiceError && error.status === 404 };
  };
  const answer = await api.read<{ rules?: RuleView[] }>(projectPath(projectId, "/task-methods")).catch(failed);
  const heard = !("error" in answer) || answer.gone;
  const named: ReadonlyArray<{ id: string; name: string; why: string | undefined }> = !heard ? (before?.tabs.manual ?? []).map(row => ({ id: row.id, name: row.title, why: row.said ? row.unread : undefined }))
    : "error" in answer ? []
      : (answer.rules ?? []).filter(rule => rule.state !== "taken_down").map(rule => ({ id: rule.documentId, name: rule.name, why: rule.state === "unreadable" ? rule.why : undefined }));
  const rows = await Promise.all(named.map(async ({ id, name, why }): Promise<DocRow[]> => {
    const read = await api.read<DocumentDetail>(projectPath(projectId, `/documents/${id}`)).catch(failed), said = why === undefined ? {} : { unread: why, said: true as const };
    if ("error" in read) return [{ id, title: name, kind: null, status: "published", revisionId: "", adoptedRevisionId: null, updatedAt: null, reportDay: null, unread: read.error, ...said }];
    // Taken down since its name was heard.
    if (why === undefined && read.document.status === "archived") return [];
    return [{ ...rowOf(read.document), ...said }];
  }));
  return { rows: rows.flat(), unread, unknown: !heard && (!before || !!before.manualUnknown) };
}

/** `before`: the copy on this computer, of which only what it heard about the rules is built on. */
export async function readShelf(api: Api, projectId: string, before?: DocShelf): Promise<DocShelf> {
  let unkindedUnread = false as boolean;
  /** A service from before `unkinded` refuses the word: the rest is read all the same, and the page says what it could not list. */
  const readOne = (query: string) => whole(api, projectId, query).catch(error => {
    if (!query.startsWith("kind=unkinded") || !(error instanceof ServiceError) || error.status !== 400) throw error;
    unkindedUnread = true;
    return { items: [] as Document[], more: false };
  });
  const [manual, read] = await Promise.all([readManual(api, projectId, before), Promise.all(sources.map(async ([tab, queries]) => {
    const answers = await Promise.all(queries.map(readOne));
    // Of one kind they come in the service's order (the daily ones by their day); two kinds together go by when they last changed.
    return { tab, rows: together(answers), more: answers.some(answer => answer.more) };
  }))]);
  const tabs = { ...Object.fromEntries(read.map(({ tab, rows }) => [tab, notRules(rows, manual.rows)])), manual: manual.rows } as DocShelf["tabs"];
  // One more than there are rules, up to what the service gives at once: among so many there is one that is not on 手册, if any is.
  const some = Math.min(100, manual.rows.length + 1);
  const one = async (kind: string) => notRules((await api.read<Page<Document>>(projectPath(projectId, `/documents?limit=${some}&kind=${kind}&status=active`))).items, manual.rows).length > 0;
  const anyReport = tabs.report.length > 0 || await one("other_report") || await one("delivery_report");
  return { tabs, more: read.filter(item => item.more).map(item => item.tab), anyReport, ...unkindedUnread ? { unkindedUnread: true as const } : {},
    ...manual.unread ? { manualUnread: true as const } : {}, ...manual.unknown ? { manualUnknown: true as const } : {} };
}

/**
 * The documents a title search finds, or (`kind: "report"`, 看全部 of 报告) every report that is no daily one, drafts and handed-in ones
 * included. A Task's own text is read on its Task. The service filters by one kind only, so a page can hold nothing to show: the next is
 * read then, a few at most, and 更多 goes on from where it stopped.
 */
export async function findDocuments(api: Api, projectId: string, { search, kind, cursor }: { search?: string; kind?: "report"; cursor?: string }): Promise<DocFound> {
  const query = ["limit=100", "status=active", kind && `kind=${kind}`, search && `search=${encodeURIComponent(search)}`].filter(Boolean).join("&");
  let next: string | null = cursor ?? null, items: Document[] = [];
  for (let page = 0; page < shelfPages && items.length === 0 && (page === 0 || next !== null); page += 1) {
    const answer: Page<Document> = await api.read<Page<Document>>(projectPath(projectId, `/documents?${query}${next ? `&cursor=${encodeURIComponent(next)}` : ""}`));
    next = answer.nextCursor;
    items = answer.items.filter(item => item.kind !== "task" && !(kind === "report" && item.reportDay));
  }
  return { items: items.map(rowOf), nextCursor: next };
}
