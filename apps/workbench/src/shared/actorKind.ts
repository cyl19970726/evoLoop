const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export type ActorKind = "missing" | "me" | "account" | "worker" | "schedule" | "opaque";

/** What kind of identity an actor ID is. `me` is the reader, when the page says “我” for them. */
export function actorKind(actorId: string | null | undefined, me?: string): ActorKind {
  const value = actorId?.trim() ?? "";
  if (!value) return "missing";
  if (me && value === me) return "me";
  if (/^worker-/i.test(value)) return "worker";
  if (/^schedule:/i.test(value)) return "schedule";
  return uuid.test(value) ? "opaque" : "account";
}
