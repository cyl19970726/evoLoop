import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import type { WorkspaceRuntimeUpdate, WorkspaceState } from "@evoloop/contracts/session-timeline";
import { mapWorkspaceItem } from "./workspace-map.js";

const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
interface Writing { itemId: string; turnId: string; from: number; changes: unknown[] }

/**
 * A change to files while the model still writes it. The engine tells of a change only once all of it is there, which for a long file is a minute of
 * silence; with `features.apply_patch_streaming_events` it also gives what has come so far, about twice a second. That is told on here as the step
 * itself, at work, under the id it will have once it is made, so the step that follows takes its place; until then it is marked `onlyWritten`.
 *
 * Not every change that was being written is made: the patch may not fit, the connection may break and the model begin again, the person may stop it.
 * The engine then says nothing more of it (seen on 0.170.0). So one that the engine did not begin with is given up here when the answer, the attempt or
 * the Turn is over, or when the model goes on to say or think something. Should the engine begin with it after all, its own word comes later and stands.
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
    const begins = method === "item/started";
    // It is being made now.
    if ((begins || method === "item/completed") && open.delete(String(item?.id))) { if (!open.size) this.threads.delete(threadId); return []; }
    // Of the usage an engine tells only where the provider does.
    if (!["thread/tokenUsage/updated", "error", "turn/completed"].includes(method) && !(begins && (item?.type === "agentMessage" || item?.type === "reasoning"))) return [];
    this.threads.delete(threadId);
    return [...open.values()].flatMap(writing => this.step(writing, "interrupted", binding, generation));
  }
  clear(): void { this.threads.clear(); }

  private step(writing: Writing, state: WorkspaceState, binding: RuntimeBinding, generation: string | null): WorkspaceRuntimeUpdate[] {
    const observedAt = new Date(this.now()).toISOString();
    const entry = mapWorkspaceItem({ type: "fileChange", id: writing.itemId, changes: writing.changes, status: "inProgress" }, writing.turnId, binding, observedAt, writing.from);
    if (entry?.kind !== "tool") return [];
    // What it says in full can be read once the engine keeps it, not before.
    const told = { ...entry, state, onlyWritten: true as const, detailAvailable: false, detailReason: null,
      freshness: "live" as const, order: { kind: "live-item" as const, key: entry.id, position: null, generation } };
    return [{ projectId: binding.projectId, sessionId: binding.sessionId, threadId: binding.nativeThreadId, turnId: writing.turnId, observedAt, kind: "entry", entry: told }];
  }
}
