// Which object an unconfirmed operation was about, read in this project: shared by 结果未知的操作 (OperationsPage.tsx) and the rows of
// 等你处理的 on 今天 (features/overview/WaitingList.tsx), under one query key so both say the same name.
import { ApiError, api, errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { originKindLabel, type OriginKind, type OriginRead, type ReceiptOrigin } from "./operationsPresentation";

const notFound = (error: unknown) => error instanceof ApiError && error.status === 404;
const mismatch = (kind: OriginKind) => new Error(`${originKindLabel[kind]}响应与回执不符`);

/** The object's name, read in this project. A 404 means it is not here; an empty revision list too. */
async function readName(projectId: string, kind: OriginKind, id: string): Promise<string> {
  const client = api();
  if (kind === "task") {
    const { task } = await client.task(projectId, id);
    if (task.projectId !== projectId || task.id !== id) throw mismatch(kind);
    return task.title;
  }
  if (kind === "document") {
    const { document } = await client.document(projectId, id);
    if (document.projectId !== projectId || document.id !== id) throw mismatch(kind);
    return document.title;
  }
  if (kind === "discussion") {
    const discussion = await client.discussion(projectId, id);
    if (discussion.projectId !== projectId || discussion.id !== id) throw mismatch(kind);
    return discussion.question.trim() || (discussion.kind === "task_collaboration" ? "任务协作" : "分工讨论");
  }
  const revisions: Array<{ projectId: string; version: number; outcome?: string; deliverable?: string }> = kind === "goal"
    ? await client.goalRevisions(projectId, id) : await client.stageRevisions(projectId, id);
  if (!Array.isArray(revisions) || !revisions.length) throw new ApiError(404, "not found");
  if (revisions.some(item => item.projectId !== projectId)) throw mismatch(kind);
  const latest = revisions.reduce((a, b) => b.version > a.version ? b : a);
  return (kind === "goal" ? latest.outcome : latest.deliverable)?.trim() || originKindLabel[kind];
}

/** The candidates in order: the first that exists in this project is the object; none means it is not here. */
async function readOrigin(projectId: string, origin: Extract<ReceiptOrigin, { kind: "object" }>): Promise<{ kind: OriginKind; name: string } | null> {
  for (const kind of origin.candidates) {
    try { return { kind, name: await readName(projectId, kind, origin.id) }; }
    catch (error) { if (!notFound(error)) throw error; }
  }
  return null;
}

export function useOriginRead(projectId: string, origin: ReceiptOrigin | null): OriginRead {
  const object = origin?.kind === "object" ? origin : null;
  const query = useProjectQuery(projectId, ["operations", "origin", object?.id, object?.candidates.join(",")],
    () => readOrigin(projectId, object!), { enabled: !!object });
  if (query.data !== undefined) return query.data ? { state: "found", ...query.data } : { state: "missing" };
  if (query.isError) return { state: "failed", reason: errorText(query.error) };
  return { state: "reading" };
}
