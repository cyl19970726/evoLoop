import type { LeaderWorkDocument, LeaderWorkDocumentReference, LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";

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

type Entry = { doc: LeaderWorkDocument; ref: LeaderWorkDocumentReference };
type TaskGroup = { task: LeaderWorkDocumentReference; entries: Entry[] };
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
  return { daily, stages: [...stages.values()], unassigned };
}

export function usageLabel({ doc, ref }: Entry) {
  if (ref.relations.includes("content")) return "任务正文";
  if (ref.relations.includes("observation")) return doc.documentKind === "report" ? "验收报告" : "验收依据";
  if (doc.documentKind === "report" && doc.title.includes("自检")) return "自检报告";
  if (ref.relations.includes("delivery")) return doc.documentKind === "report" ? "交付报告" : "交付物";
  if (ref.relations.includes("basis") || ref.relations.includes("link")) return "依据";
  return doc.documentKind === "report" ? "报告" : "相关文档";
}
