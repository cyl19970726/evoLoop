// The two reads 团队 makes beyond what 统筹安排 already read: each live duty's revisions and bindings (这周分工改了什么), and the latest review
// documents with the first sentence of their current text that says a decision or a conclusion (复盘怎么说 / 统筹怎么回). Both are existing reads of the service; nothing is derived
// from names: who wrote a review is the author of its current revision.
import type { Document, DocumentRevision } from "@evoloop/contracts";
import type { RoleRecord, RoleRevision, RoleSessionBinding } from "@evoloop/contracts/roles";
import { api } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { roleClient } from "../../shared/roleClient";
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
