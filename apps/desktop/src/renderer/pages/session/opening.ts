/**
 * When a session's preview opens by itself: for a server it started in this Turn, and for an address of one that its reply gives. Pure: what the
 * service lists and what was said go in, what might be opened comes out. Whether an address answers with a page is asked elsewhere.
 */
export interface Address { port: number; path: string }
export interface Listed { pid: number; port: number; since: string; by: "session" | "terminal" }
export interface Said { id: string; turnId: string | null; addresses: readonly Address[] }
export interface Look {
  /** The latest Turn; null: none. */
  turn: { id: string; startedAt: string | null } | null;
  services: readonly Listed[];
  /** Replies that have been said to their end. */
  replies: readonly Said[];
}
/** What may be opened: the first of `addresses` that answers with a page. */
export interface Found { from: "service" | "reply"; addresses: Address[] }

export interface Watched {
  turn: string | null;
  services: Set<string>;
  replies: Set<string>;
  /** Addresses of a reply of this Turn none of whose ports is listed yet. */
  waiting: Address[];
  /** Of this Turn: what has been opened or marked, and whether by a server appearing or by a reply. */
  opened: Set<string>;
  byService: boolean;
  byReply: boolean;
  /** In this Turn the person turned to another tab or put the right half away, or left the page. */
  touched: boolean;
  left: boolean;
}

/** The service's time for when a process began is never after the truth and may be a few seconds before it. */
const slack = 5_000;
const fresh = (turn: string | null): Omit<Watched, "services" | "replies"> =>
  ({ turn, waiting: [], opened: new Set(), byService: false, byReply: false, touched: false, left: false });

/** The first look at a session: what is there already is not news. */
export const firstLook = ({ turn, services, replies }: Look): Watched =>
  ({ ...fresh(turn?.id ?? null), services: new Set(services.map(serviceKey)), replies: new Set(replies.map(reply => reply.id)) });
const serviceKey = (service: Listed) => `${service.pid}:${service.port}`;

/** `watched` is changed: what is seen now is not found again. */
export function look(watched: Watched, { turn, services, replies }: Look): Found[] {
  if ((turn?.id ?? null) !== watched.turn) Object.assign(watched, fresh(turn?.id ?? null));
  const mine = services.filter(service => service.by === "session"), found: Found[] = [];
  const began: Listed[] = [];
  for (const service of mine) {
    if (watched.services.has(serviceKey(service))) continue;
    watched.services.add(serviceKey(service));
    if (turn?.startedAt && Date.parse(service.since) >= Date.parse(turn.startedAt) - slack) began.push(service);
  }
  for (const reply of replies) {
    if (watched.replies.has(reply.id)) continue;
    watched.replies.add(reply.id);
    // What a later reply gives stands in place of what an earlier one did.
    if (reply.turnId === watched.turn && reply.addresses.length) watched.waiting = [...reply.addresses];
  }
  const ports = new Set(mine.map(service => service.port));
  // The last one said first: that is the one the reply ends on.
  const said = watched.waiting.filter(address => ports.has(address.port)).reverse();
  if (said.length) { watched.waiting = []; found.push({ from: "reply", addresses: said }); }
  if (began.length) found.push({ from: "service", addresses: began.sort((a, b) => Date.parse(a.since) - Date.parse(b.since)).map(service => ({ port: service.port, path: "/" })) });
  return found;
}

/**
 * An address found to answer with a page: what is done with it. `busy`: the person is at something that turning to it would get in the way of.
 * Null: nothing, it has been opened already, or a reply has had the last word over a server appearing.
 */
export function take(watched: Watched, from: Found["from"], address: Address, busy: boolean): "open" | "mark" | null {
  const name = `${address.port}${address.path}`;
  if (watched.opened.has(name) || from === "service" && (watched.byService || watched.byReply)) return null;
  watched.opened.add(name);
  if (from === "service") watched.byService = true; else watched.byReply = true;
  return busy || watched.touched || watched.left ? "mark" : "open";
}
