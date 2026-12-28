import type { Task } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Task goes only to whoever has the Role it belongs to. The refusal says whose each of them is, and the steps that make it go through. */
export async function wrongRole(tx: Pick<Transaction, "getRole">, task: Pick<Task, "owner" | "state">, roleId: string): Promise<DomainError> {
  // An owner may be any words; only a Role's ID is asked for.
  const named = async (owner: string) => {
    const title = uuid.test(owner) ? (await tx.getRole(owner))?.proposal?.title : undefined;
    return title ? `“${title}”（${owner}）` : `“${owner}”`;
  };
  return new DomainError("ROLE_MISMATCH", `派不出去：任务归${await named(task.owner)}，收的人是${await named(roleId)}的。` +
    `要派给这个人，先${task.state === "todo" ? "" : "用 task.reopen 退回待办（已经交付、在等验收的别退，退了那次交付就不算了），再"}用 task.update 把 owner 改成 ${roleId}，用 task.start 开工，然后再派。` +
    "归属没写错的，派给归它的人，或者另建一件给这个人。");
}
