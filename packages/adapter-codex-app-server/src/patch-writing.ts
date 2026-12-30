import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import type { WorkspaceRuntimeUpdate, WorkspaceState } from "@evoloop/contracts/session-timeline";
import { mapWorkspaceItem } from "./workspace-map.js";

const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
interface Writing { itemId: string; turnId: string; from: number; changes: unknown[] }

/**
 * A change to files while the model still writes it. The engine tells of a change only once all of it is there, which for a long file is a minute of
 * silence; with `features.apply_patch_streaming_events` it also gives what has come so far, about twice a second. That is told on here as the step
 * itself, at work, under the id it will have once it is made, so the step that follows takes its place.
 *
 * Not every change that was being written is made: the patch may not fit, the connection may break and the model begin again, the person may stop it.
 * The engine then says nothing more of it (seen on 0.170.0). So one that is still being written when the answer, the attempt or the Turn is over
 * is ended here. Should the engine begin with it after all, its own word comes later and stands.
 */
export class PatchWriting {
  private readonly threads = new Map<string, Map<string, Writing>>();
  constructor(private readonly now: () => number = Date.now) {}

  notice(method: string, params: Record<string, unknown>, binding: RuntimeBinding, generation: string | null): WorkspaceRuntimeUpdate[] {
    const threadId = binding.nativeThreadId, item = record(params.item);
    if (method === "item/fileChange/patchUpdated") {
      const { turnId, itemId, changes } = params;
      if (typeof turnId !== "string" || !turnId || typeof itemId !== "string" || !itemId || !Array.isArray(changes) || !changes.length) return [];
      const open = this.threads.get(threadId) ?? new Map<string, Writing>();
      this.threads.set(threadId, open);
      const writing = { itemId, turnId, from: open.get(itemId)?.from ?? this.now(), changes };
      open.set(itemId, writing);
      return this.step(writing, "running", binding, generation);
    }
    const open = this.threads.get(threadId);
    if (!open) return [];
    if (method === "item/started" || method === "item/completed") { if (typeof item?.id === "string") open.delete(item.id); }
    // The answer with the patch in it is over and the engine did not begin with the patch: it did not fit.
    else if (method === "thread/tokenUsage/updated") return this.end(open, "failed", binding, generation);
    else if (method === "error" || method === "turn/completed") return this.end(open, "interrupted", binding, generation);
    if (!open.size) this.threads.delete(threadId);
    return [];
  }
  clear(): void { this.threads.clear(); }

  private end(open: Map<string, Writing>, state: WorkspaceState, binding: RuntimeBinding, generation: string | null): WorkspaceRuntimeUpdate[] {
    this.threads.delete(binding.nativeThreadId);
    // Nothing of it went into a file, so it names the files and counts no lines.
    return [...open.values()].flatMap(writing => this.step({ ...writing, changes: writing.changes.map(change => ({ ...record(change), diff: "" })) }, state, binding, generation));
  }
  private step(writing: Writing, state: WorkspaceState, binding: RuntimeBinding, generation: string | null): WorkspaceRuntimeUpdate[] {
    const observedAt = new Date(this.now()).toISOString();
    const entry = mapWorkspaceItem({ type: "fileChange", id: writing.itemId, changes: writing.changes, status: "inProgress" }, writing.turnId, binding, observedAt, writing.from);
    if (entry?.kind !== "tool") return [];
    const { files, filesTruncated, changeTotals, ...named } = entry;
    // What it says in full can be read once the engine keeps it, not before.
    const told = { ...named, ...(state === "running" ? { files, filesTruncated, changeTotals } : {}), state, detailAvailable: false, detailReason: null,
      freshness: "live" as const, order: { kind: "live-item" as const, key: entry.id, position: null, generation } };
    return [{ projectId: binding.projectId, sessionId: binding.sessionId, threadId: binding.nativeThreadId, turnId: writing.turnId, observedAt, kind: "entry", entry: told }];
  }
}
