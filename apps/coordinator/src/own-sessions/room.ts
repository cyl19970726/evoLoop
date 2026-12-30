// How many own Sessions may be open at once (`maxOpen`; docs/architecture/own-sessions.md, 第 6 节).
import type { OwnSessionRecord, OwnSessionStore } from "@evoloop/contracts/own-session-store";
import { holdsSlot, ownSessionsFull } from "@evoloop/contracts/own-sessions";
import { DomainError } from "@evoloop/contracts/ports";

/** Asked in the transaction that takes the slot. `again`: one that was put aside is taken up. Null: the project has no entry, and no number to keep to. */
export function assertRoom(existing: readonly Pick<OwnSessionRecord, "state">[], maxOpen: number | null, again = false): void {
  if (maxOpen === null || existing.filter(value => holdsSlot(value.state)).length < maxOpen) return;
  throw new DomainError(ownSessionsFull, `最多同时开 ${maxOpen} 个，${again ? "接着做它要先结束或者留着一个" : "先结束或者留着一个"}。`);
}

/** Words said in a Session put aside, and a question asked there, take it up again with the saving of them. */
export async function takeUp(records: Pick<OwnSessionStore, "list" | "update">, own: OwnSessionRecord, maxOpen: number | null, at: string): Promise<void> {
  assertRoom(await records.list(), maxOpen, true);
  if (!await records.update({ ...own, state: "open", problem: null, version: own.version + 1, lastAt: at })) throw new DomainError("VERSION_CONFLICT", "这个会话刚刚变过，再发一次。");
}
