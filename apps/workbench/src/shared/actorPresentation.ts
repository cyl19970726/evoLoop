import { currentNames, dutyName } from "./actorNames";

import { actorKind } from "./actorKind";
export { actorKind, type ActorKind } from "./actorKind";

/** A registered identity takes precedence over names that resemble runtime credentials. */
export function actorText(actorId: string | null | undefined, me?: string): string {
  if (actorId?.trim() && actorId.trim() === me) return "我";
  return dutyName(actorId) ?? "未记录";
}

/** The full value to keep under 完整标识 when `actorText` does not write it, or null. */
export function actorIdentifier(actorId: string | null | undefined, me?: string): string | null {
  if (currentNames().labels.has(actorId?.trim() ?? "")) return null;
  const kind = actorKind(actorId, me);
  return kind === "worker" || kind === "schedule" || kind === "opaque" ? actorId!.trim() : null;
}

/** A 完整标识 row for an actor: empty (left out by FullIdentifiers) when the text already names them. */
export const actorRow = (label: string, actorId: string | null | undefined, me?: string) => ({ label, value: actorIdentifier(actorId, me) });
