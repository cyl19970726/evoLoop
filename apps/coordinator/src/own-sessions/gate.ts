import { createHmac, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Nobody but its opener finds an own Session. In a request from anybody else, every ID of one, or of its seat or of something
 * said in it, is exchanged before the route sees it for an ID that nothing has. The route then answers as it does for an ID that
 * does not exist, in the same words, whatever the method, and nothing is read or changed; the answer names the ID that was asked.
 * One place, so a new route is covered without knowing of it.
 */
export function registerOwnSessionGate(app: FastifyInstance, hidden: (projectId: string, ids: string[], actorId: string) => Promise<string[]>): void {
  const key = randomBytes(32), swapped = new WeakMap<FastifyRequest, Array<[string, string]>>();
  // The same for the same caller and ID while the service runs, so that a repeated request is the same request.
  const standIn = (actorId: string, id: string) => {
    const hex = createHmac("sha256", key).update(`${actorId}\n${id}`).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  app.addHook("preHandler", async request => {
    // A worker is held to its own loop by its own guard.
    if (!request.principal || request.workerIdentity) return;
    const projectId = (request.params as { projectId?: unknown } | undefined)?.projectId ?? (request.body as { projectId?: unknown } | null | undefined)?.projectId;
    if (typeof projectId !== "string" || !whole.test(projectId)) return;
    const named = new Set<string>();
    // An address may hold an ID inside a longer value ("owned:…", a list); in a body only a value that is an ID counts, so words are left alone.
    for (const part of [request.params, request.query]) visit(part, value => { for (const id of value.match(inside) ?? []) named.add(id.toLowerCase()); return value; });
    visit(request.body, value => { if (whole.test(value)) named.add(value.toLowerCase()); else if (ownKey.test(value)) named.add(value.slice(6).toLowerCase()); return value; });
    named.delete(projectId.toLowerCase());
    const found = await hidden(projectId, [...named], request.principal.actorId);
    if (!found.length) return;
    const exchange = new Map(found.map(id => [id.toLowerCase(), standIn(request.principal!.actorId, id.toLowerCase())]));
    const swap = (value: string) => value.replace(inside, id => exchange.get(id.toLowerCase()) ?? id);
    request.params = visit(request.params, swap);
    request.query = visit(request.query, swap);
    request.body = visit(request.body, value => whole.test(value) || ownKey.test(value) ? swap(value) : value);
    swapped.set(request, [...exchange]);
  });
  app.addHook("onSend", async (request, _reply, payload) => {
    const exchange = swapped.get(request);
    return exchange && typeof payload === "string" ? exchange.reduce((text, [id, stand]) => text.replaceAll(stand, id), payload) : payload;
  });
}

const id = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const inside = new RegExp(id, "gi"), whole = new RegExp(`^${id}$`, "i"), ownKey = new RegExp(`^owned:${id}$`, "i");
/** A copy with every string passed through `change`. */
function visit(value: unknown, change: (text: string) => string): any {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map(item => visit(item, change));
  if (!value || typeof value !== "object" || Buffer.isBuffer(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, visit(item, change)]));
}
