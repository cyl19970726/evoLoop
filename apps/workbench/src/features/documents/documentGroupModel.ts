// 文档 without a document open (docs/frontend/pages/documents.md): the two documents read every day, every other document under the Task that
// holds it, the Tasks under their milestone, and the documents no Task holds. Pure, so the page and its tests agree.
import type { LeaderWorkDocument, LeaderWorkDocumentReference, LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Tone } from "@evoloop/ui";
import { plainNames } from "../../shared/actorNames";
import { orderStageTasks, stageTaskTag } from "../../shared/taskTag";
import type { JourneyMilestone, ProgressGroup } from "../stages";

// The scheduling task and its daily result are different records. The recurring task names the
// continuing assessment document as the place where the Leader writes each day's result.
const dailySeries = [
  { label: "每日复盘", titles: ["每日复盘"] },
  { label: "Leader 每日排程对账", titles: ["Leader 每日排程对账", "Leader 编制评估（接入后）"] },
];

export async function readDocumentGroups(read: (cursor?: string) => Promise<LeaderWorkPage<LeaderWorkTask | LeaderWorkDocument>>) {
  const documents: LeaderWorkDocument[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let sequence: number | undefined;
  do {
    const page = await read(cursor);
    if (page.partial || (sequence !== undefined && sequence !== page.changeSequence))
      throw new Error("文档目录已变化，请重新读取");
    sequence = page.changeSequence;
    for (const item of page.items) {
      if (item.kind !== "document") throw new Error("文档目录读到了其他类型的记录");
      documents.push(item);
    }
    if (!page.nextCursor) {
      if (documents.length !== page.total) throw new Error("文档目录没有读全");
      break;
    }
    cursor = page.nextCursor;
    if (seen.has(cursor)) throw new Error("文档目录分页重复");
    seen.add(cursor);
  } while (cursor);
  return groupDocuments(documents);
}

/** One document under one Task. `at` is when the record that cites it was made (an acceptance, a delivery), when known. */
export type Entry = { doc: LeaderWorkDocument; ref: LeaderWorkDocumentReference; at?: string };
export type TaskGroup = { task: LeaderWorkDocumentReference; entries: Entry[] };
type StageGroup = { id: string; title: string; tasks: TaskGroup[] };
const closed = (group: TaskGroup) => group.task.state === "done" || group.task.state === "cancelled";

export function groupDocuments(items: LeaderWorkDocument[]) {
  const docs = items.filter(doc => doc.status !== "archived").sort((a, b) =>
    b.dates.currentRevisionAt.localeCompare(a.dates.currentRevisionAt) || a.documentId.localeCompare(b.documentId));
  const daily = dailySeries.map(({ label, titles }) => ({ label, doc: docs.find(doc =>
    doc.documentKind !== "task" && titles.includes(doc.title.trim())) }));
  const chosen = new Set(daily.map(item => item.doc?.documentId));
  const unassigned: LeaderWorkDocument[] = [];
  const tasks = new Map<string, TaskGroup>();
  for (const doc of docs) {
    if (chosen.has(doc.documentId)) continue;
    if (!doc.references.length) unassigned.push(doc);
    for (const ref of doc.references) {
      const group = tasks.get(ref.taskId) ?? { task: ref, entries: [] };
      group.entries.push({ doc, ref });
      tasks.set(ref.taskId, group);
    }
  }
  const stages = new Map<string, StageGroup>();
  for (const group of [...tasks.values()].sort((a, b) => Number(closed(a)) - Number(closed(b)) || a.task.title.localeCompare(b.task.title, "zh-CN"))) {
    const stage = group.task.stage;
    const key = stage?.id ?? "";
    const section = stages.get(key) ?? { id: key, title: stage?.title ?? "未关联里程碑", tasks: [] };
    section.tasks.push(group);
    stages.set(key, section);
  }
  const attached = new Set([...tasks.values()].flatMap(group => group.entries.map(entry => entry.doc.documentId))).size;
  return { daily, stages: [...stages.values()], tasks: [...tasks.values()], unassigned, attached };
}

export type DocumentGroups = ReturnType<typeof groupDocuments>;

/** The header's count: every live document once, as 每天读的, held by a Task, or held by none. The three always add up to the total. */
export function documentCounts(groups: Pick<DocumentGroups, "daily" | "attached" | "unassigned">) {
  const daily = groups.daily.filter(item => item.doc).length, loose = groups.unassigned.length;
  return { daily, attached: groups.attached, loose, total: daily + groups.attached + loose };
}

export function countLine(counts: ReturnType<typeof documentCounts>): string {
  return `${counts.total} 份：${counts.daily} 份每天读 · ${counts.attached} 份挂在任务下 · ${counts.loose} 份不属于任何任务`;
}

/** What a document is to the Task that holds it. `visual` is whether its revision carries 当前图 / 目标图, when that was read. */
export type DocRole = "content" | "picture" | "acceptance" | "selfcheck" | "delivery" | "basis" | "other";
export function docRole({ doc, ref }: Entry, visual?: boolean): DocRole {
  if (ref.relations.includes("content")) return "content";
  if (ref.relations.includes("observation")) return "acceptance";
  if (visual ?? (/图/u.test(doc.title) && !ref.relations.includes("delivery") && doc.documentKind !== "report")) return "picture";
  if (doc.documentKind === "report" && doc.title.includes("自检")) return "selfcheck";
  if (ref.relations.includes("delivery")) return "delivery";
  if (ref.relations.includes("basis") || ref.relations.includes("link")) return "basis";
  return "other";
}

const roleWord: Record<DocRole, string> = {
  content: "任务正文", picture: "图", acceptance: "验收报告", selfcheck: "交付自检", delivery: "交付说明", basis: "依据", other: "相关文档",
};
const numbered = new Set<DocRole>(["acceptance", "selfcheck", "delivery"]);
const at = (entry: Entry) => entry.at ?? entry.doc.dates.currentRevisionAt;

/**
 * One Task's documents in reading order, each with what it is: the Task's text, its pictures, then reports and deliveries newest first, each
 * counted from the first (第 3 次验收报告), then whatever else it holds.
 */
export function taskDocuments(entries: readonly Entry[], visual: (documentId: string) => boolean | undefined = () => undefined) {
  const rows = entries.map(entry => ({ entry, role: docRole(entry, visual(entry.doc.documentId)) }));
  const nth = new Map<string, number>();
  for (const role of numbered) rows.filter(row => row.role === role).sort((a, b) => at(a.entry).localeCompare(at(b.entry)))
    .forEach((row, index) => nth.set(row.entry.doc.documentId, index + 1));
  const rank = (role: DocRole) => role === "content" ? 0 : role === "picture" ? 1 : numbered.has(role) ? 2 : 3;
  return rows.sort((a, b) => rank(a.role) - rank(b.role) || at(b.entry).localeCompare(at(a.entry)) || a.entry.doc.title.localeCompare(b.entry.doc.title, "zh-CN"))
    .map(({ entry, role }) => ({ entry, role, label: nth.has(entry.doc.documentId) ? `第 ${nth.get(entry.doc.documentId)} 次${roleWord[role]}` : roleWord[role] }));
}

/** What a Task holds, in a few words: “7 份：正文、图、3 份交付自检、2 份验收报告”. */
export function taskDocumentSummary(entries: readonly Entry[]): string {
  const roles = entries.map(entry => docRole(entry));
  const count = (role: DocRole) => roles.filter(item => item === role).length;
  const parts = [count("content") ? "正文" : "", count("picture") ? "图" : "",
    ...(["acceptance", "selfcheck", "delivery", "basis", "other"] as const).map(role => count(role) ? `${count(role)} 份${roleWord[role]}` : "")].filter(Boolean);
  return `${entries.length} 份：${parts.join("、")}`;
}

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const citations = new RegExp(`(?<![0-9a-f-])(${uuid})@(${uuid})(?![0-9a-f-])|/documents/(${uuid})\\?revision=(${uuid})`, "giu");

/** The fixed documents a record's text cites: `文档@修订` or a pinned document address. */
export function citedDocuments(text: string): Array<{ documentId: string; revisionId: string }> {
  const found = new Map<string, string>();
  for (const hit of text.matchAll(citations)) {
    const documentId = (hit[1] ?? hit[3])!.toLowerCase(), revisionId = (hit[2] ?? hit[4])!.toLowerCase();
    if (!found.has(documentId)) found.set(documentId, revisionId);
  }
  return [...found].map(([documentId, revisionId]) => ({ documentId, revisionId }));
}

interface CitingRecord { evidence: string; reason: string; createdAt: string }
/**
 * A Task's documents with the reports its own acceptances and deliveries cite added: the document index links a report to the Task only when it
 * recognises the citation, and a report it missed still belongs to the Task whose record names it. A cited document already listed keeps its row
 * and gains the cited revision when it had none.
 */
export function withCitedReports(entries: readonly Entry[], task: Pick<LeaderWorkDocumentReference, "taskId" | "title" | "state">,
  records: { observations?: readonly CitingRecord[] | null; deliveries?: ReadonlyArray<{ technicalEvidence: string; reason: string; createdAt: string }> | null } | undefined,
  documents: ReadonlyMap<string, LeaderWorkDocument>): Entry[] {
  const out = entries.map(entry => ({ ...entry, ref: { ...entry.ref } }));
  const add = (text: string, createdAt: string, relation: "observation" | "delivery") => {
    for (const { documentId, revisionId } of citedDocuments(text)) {
      const known = out.find(entry => entry.doc.documentId === documentId);
      if (known) {
        if (known.ref.relations.includes("content")) continue;
        if (!known.ref.relations.includes(relation)) known.ref = { ...known.ref, relations: [...known.ref.relations, relation] };
        known.ref.reportRevisionId ??= revisionId;
        known.at ??= createdAt;
        continue;
      }
      const doc = documents.get(documentId);
      if (doc) out.push({ doc, at: createdAt, ref: { taskId: task.taskId, title: task.title, state: task.state, relations: [relation], reportRevisionId: revisionId } });
    }
  };
  for (const item of records?.observations ?? []) add(`${item.evidence}\n${item.reason}`, item.createdAt, "observation");
  for (const item of records?.deliveries ?? []) add(`${item.technicalEvidence}\n${item.reason}`, item.createdAt, "delivery");
  return out;
}

export interface TaskRow {
  taskId: string; title: string; tag: { label: string; tone: Tone }; closed: boolean; entries: Entry[];
}
export interface MilestoneSection {
  key: string; stageId: string | null; name: string; due: string | null; status: string; group: ProgressGroup | "none";
  open: TaskRow[]; closed: TaskRow[];
}

/** A milestone's colour wherever 文档 draws it, as 目标与里程碑 does: blue in work, amber waiting for a review, grey reached. */
export const sectionTone: Record<MilestoneSection["group"], Tone> = { working: "running", review: "waiting", achieved: "idle", other: "idle", none: "idle" };

const stateTag: Record<LeaderWorkDocumentReference["state"], { label: string; tone: Tone }> = {
  todo: { label: "待办", tone: "idle" }, in_progress: { label: "在做", tone: "running" }, done: { label: "已关闭", tone: "idle" }, cancelled: { label: "已取消", tone: "idle" },
};

/**
 * The Tasks that hold documents, under their milestones in the order 目标与里程碑 lists them (在做, 等你回看, other, 已达成), then the milestones the
 * projection did not list, then the Tasks under none. A Task's milestone, state and tag come from the work read (the same rows 今天 and 目标与里程碑
 * draw); while that is unread the document index's own record of the Task stands in. Open Tasks first, in the order that needs a decision first.
 */
export function milestoneSections(groups: readonly TaskGroup[], work: ReadonlyMap<string, LeaderWorkTask> | null, milestones: readonly JourneyMilestone[]): MilestoneSection[] {
  const sections = new Map<string, MilestoneSection>();
  const order = new Map(milestones.map((row, index) => [row.stage.id, index]));
  const known = new Map(milestones.map(row => [row.stage.id, row]));
  const withWork: Array<{ row: TaskRow; item: LeaderWorkTask; key: string }> = [];
  for (const group of groups) {
    const item = work?.get(group.task.taskId);
    const stageId = work ? item?.stage?.stageId ?? (item ? null : group.task.stage?.id ?? null) : group.task.stage?.id ?? null;
    const key = stageId ?? "";
    if (!sections.has(key)) {
      const row = stageId ? known.get(stageId) : undefined;
      sections.set(key, {
        key, stageId, group: !stageId ? "none" : row?.group ?? "other",
        name: !stageId ? "不属于里程碑的任务" : row?.name ?? (plainNames(item?.stage?.shortName || group.task.stage?.title) || "名称未登记"),
        due: row ? row.stage.dueOn : item?.stage?.dueOn ?? null, status: row?.shortStatus ?? "", open: [], closed: [],
      });
    }
    const closed = item ? item.taskState === "done" || item.taskState === "cancelled" : group.task.state === "done" || group.task.state === "cancelled";
    const row: TaskRow = { taskId: group.task.taskId, title: plainNames(item?.title ?? group.task.title), tag: item ? stageTaskTag(item) : stateTag[group.task.state],
      closed, entries: group.entries };
    if (item) withWork.push({ row, item, key });
    else (closed ? sections.get(key)!.closed : sections.get(key)!.open).push(row);
  }
  // Rows read from the work index first, in its order; the others after them by title.
  const placed = new Map(orderStageTasks(withWork.map(({ item }) => item)).map((item, index) => [item.taskId, index]));
  for (const section of sections.values()) for (const list of [section.open, section.closed]) list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  for (const { row, key } of [...withWork].sort((a, b) => placed.get(b.item.taskId)! - placed.get(a.item.taskId)!)) {
    const section = sections.get(key)!;
    (row.closed ? section.closed : section.open).unshift(row);
  }
  const rank = (section: MilestoneSection) => section.stageId === null ? Infinity : order.get(section.stageId) ?? milestones.length;
  return [...sections.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "zh-CN"));
}

const pad = (value: number) => String(value).padStart(2, "0");
/** When, in the reader's time zone: 今天 04:04, 昨天 22:10, 12-05 09:00 (another year writes its year). */
export function shortTime(iso: string | null | undefined, now: number): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return "时间未读到";
  const today = new Date(now), yesterday = new Date(now - 86_400_000);
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (at.toDateString() === today.toDateString()) return `今天 ${clock}`;
  if (at.toDateString() === yesterday.toDateString()) return `昨天 ${clock}`;
  const day = `${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${at.getFullYear() === today.getFullYear() ? "" : `${at.getFullYear()}-`}${day} ${clock}`;
}
