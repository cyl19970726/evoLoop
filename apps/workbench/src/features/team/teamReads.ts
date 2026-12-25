// The two reads 团队 makes beyond what 统筹安排 already read: each live duty's revisions and bindings (这周分工改了什么), and the latest review
// documents with the first sentence of their current text that says a decision or a conclusion (复盘怎么说 / 统筹怎么回). Both are existing reads of the service; nothing is derived
// from names: who wrote a review is the author of its current revision.
import type { Document, DocumentRevision } from "@evoloop/contracts";
import type { Team } from "@evoloop/contracts/team-spec";
import type { RoleRecord, RoleRevision, RoleSessionBinding } from "@evoloop/contracts/roles";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { api, requestNullable } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { roleClient } from "../../shared/roleClient";
import { laterWait } from "../../shared/taskGroups";
import { changeWindowMs, conclusionSentence } from "./teamModel";

/** At most this many duties are read for their changes: past it the block says it read only these. */
export const changeDutyLimit = 12;

export interface DutyHistory { role: RoleRecord; revisions: RoleRevision[]; bindings: RoleSessionBinding[] }

/** Revisions and bindings of the duties changed in the last seven days (a duty whose record is older than that and unchanged is not read). */
export function useDutyHistories(projectId: string, roles: readonly RoleRecord[] | null) {
  const now = Date.now();
  const live = (roles ?? []).filter(role => role.state !== "rejected" && role.state !== "deferred");
  const ids = live.map(role => `${role.id}:${role.version}`).join(",");
  return useProjectQuery(projectId, ["team", "duty-histories", ids], async signal => {
    const client = roleClient("", projectId);
    const chosen = live.slice(0, changeDutyLimit);
    const histories = await Promise.all(chosen.map(async role => {
      signal.throwIfAborted();
      const [revisions, bindings] = await Promise.all([client.revisions(role.id), client.bindings(role.id)]);
      if (!Array.isArray(revisions) || !Array.isArray(bindings)) throw new Error("职责的修改记录不完整");
      return { role, revisions, bindings } satisfies DutyHistory;
    }));
    return { histories, complete: chosen.length === live.length, observedAt: now };
  }, { enabled: !!roles });
}

export interface ReviewNote { document: Document; author: string; at: string; sentence: string }

/** The newest review documents (kind 复盘), with who wrote the current text and its first sentence. */
export function useReviewNotes(projectId: string) {
  return useProjectQuery(projectId, ["team", "review-notes"], async signal => {
    const page = await api().documents(projectId, undefined, "organization_review", "active", signal);
    const recent = page.items.filter(item => item.projectId === projectId && item.kind === "organization_review")
      .sort((a, b) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "")).slice(0, 4);
    const notes = await Promise.all(recent.map(async document => {
      try {
        const revision: DocumentRevision = await api().documentRevision(projectId, document.id, document.currentRevisionId);
        return { document, author: revision.author, at: revision.createdAt, sentence: revision.format === "markdown" ? conclusionSentence(revision.body ?? "") : "" };
      } catch {
        return { document, author: "", at: document.updatedAt ?? "", sentence: "" };
      }
    }));
    return { notes, within: notes.filter(note => Date.now() - Date.parse(note.at) <= changeWindowMs) };
  });
}

/**
 * The next look agreed for each of a few tasks, when it falls on a later day than today (the rule of the task list's 约好以后再看: shared/taskGroups
 * laterWait). A task whose record was not read is simply absent: the page then says nothing about a later look, it does not say there is none.
 */
export function useLaterLooks(projectId: string, tasks: readonly LeaderWorkTask[]) {
  const key = tasks.map(task => `${task.taskId}:${task.currentRevisionId}`).join(",");
  return useProjectQuery(projectId, ["team", "later-looks", key], async signal => {
    const now = Date.now(), looks = new Map<string, string>();
    for (let offset = 0; offset < tasks.length; offset += 8) {
      signal.throwIfAborted();
      await Promise.all(tasks.slice(offset, offset + 8).map(async task => {
        const followUp = (await api().taskFollowUp(projectId, task.taskId).catch(() => null))?.followUp;
        const nextCheckAt = followUp?.taskId === task.taskId && followUp.taskRevisionId === task.currentRevisionId ? followUp.nextCheckAt : null;
        const wait = laterWait(task, { nextCheckAt }, now);
        if (wait?.at) looks.set(task.taskId, wait.at);
      }));
    }
    return looks;
  }, { enabled: tasks.length > 0, retry: false, keepPrevious: true });
}

export interface MyHandoff {
  taskId: string;
  title: string;
  state: "assigned" | "accepted";
}

/** The inbox is scoped by the service to the signed-in recipient. Old handoffs remain in that inbox for return. */
export function useMyHandoffs(projectId: string, actorId: string, active: boolean) {
  return useProjectQuery(projectId, ["team", "my-handoffs", actorId], async signal => {
    const items = new Map<string, MyHandoff>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = await api().personalHandoffs(projectId, cursor, signal);
      if (!Array.isArray(page.items) || (page.nextCursor !== null && typeof page.nextCursor !== "string"))
        throw new Error("个人交接读取不完整");
      for (const row of page.items) {
        if (row.projectId === projectId && row.recipientActorId === actorId && row.stale === false &&
            (row.state === "assigned" || row.state === "accepted"))
          items.set(row.taskId, { taskId: row.taskId, title: row.title, state: row.state });
      }
      cursor = page.nextCursor;
      if (cursor !== null) {
        if (!cursor || cursors.has(cursor)) throw new Error("个人交接读取不完整");
        cursors.add(cursor);
      }
    } while (cursor !== null);
    return [...items.values()];
  }, { enabled: active, retry: false });
}

/** The team.yml in force, or null when the project has not applied one. */
export function useAppliedTeam(projectId: string) {
  return useProjectQuery(projectId, ["team", "applied"], () => requestNullable<{ version: number; spec: Team | null }>("", `/api/projects/${encodeURIComponent(projectId)}/team`, 15000), { retry: false, keepPrevious: true });
}
