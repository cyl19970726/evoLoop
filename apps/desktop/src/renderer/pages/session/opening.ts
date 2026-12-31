/**
 * When a session's preview opens by itself: for an address of a server of its that its reply gives, for a server it started in a Turn that is over
 * and that still runs (one a test put up is gone by then), and, where no server answers, for a web file the Turn wrote. Pure: what the service lists and what was said go in, what might be opened comes out. Whether an address
 * answers with a page is asked elsewhere.
 */
export interface Address { port: number; path: string }
export interface Listed { pid: number; port: number; since: string; by: "session" | "terminal" }
export interface Said { id: string; turnId: string | null; addresses: readonly Address[] }
export interface Look {
  /** The latest Turn; null: none. `over`: it has come to its end, however it did. */
  turn: { id: string; startedAt: string | null; over: boolean } | null;
  services: readonly Listed[];
  /** Replies that have been said to their end. */
  replies: readonly Said[];
}
/** What may be opened: the first of `addresses` that answers with a page. */
/** `quiet`: of a Turn they had turned away from, found only when the next had begun: marked, not turned to. */
export interface Found { from: "service" | "reply"; addresses: Address[]; quiet?: true }

export interface Watched {
  turn: string | null;
  services: Set<string>;
  replies: Set<string>;
  /** Servers begun in this Turn that no reply has given: due when it is over, if they still run. */
  held: Listed[];
  /** Addresses of a reply of this Turn none of whose ports is listed yet. */
  waiting: Address[];
  /** Of this Turn: what has been opened or marked, and whether by a server appearing or by a reply. */
  opened: Set<string>;
  byService: boolean;
  byReply: boolean;
  byFile: boolean;
  /** In this Turn the person turned to another tab or put the right half away, or left the page. */
  touched: boolean;
  left: boolean;
}

/** The service's time for when a process began is never after the truth and may be a few seconds before it. */
const slack = 5_000;
const fresh = (turn: string | null): Omit<Watched, "services" | "replies"> =>
  ({ turn, held: [], waiting: [], opened: new Set(), byService: false, byReply: false, byFile: false, touched: false, left: false });

/** The first look at a session: what is there already is not news. */
export const firstLook = ({ turn, services, replies }: Look): Watched =>
  ({ ...fresh(turn?.id ?? null), services: new Set(services.map(serviceKey)), replies: new Set(replies.map(reply => reply.id)) });
const serviceKey = (service: Listed) => `${service.pid}:${service.port}`;

/** `watched` is changed: what is seen now is not found again. */
export function look(watched: Watched, { turn, services, replies }: Look): Found[] {
  const mine = services.filter(service => service.by === "session"), running = new Set(mine.map(serviceKey)), found: Found[] = [];
  const due = (quiet: boolean) => {
    const still = watched.held.filter(service => running.has(serviceKey(service))).sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
    watched.held = [];
    if (still.length) found.push({ from: "service", addresses: still.map(service => ({ port: service.port, path: "/" })), ...quiet && { quiet: true as const } });
  };
  if ((turn?.id ?? null) !== watched.turn) {
    // The next one has begun, so the one before it is over. Only marked: turned to, it would take the new Turn's one.
    due(true);
    Object.assign(watched, fresh(turn?.id ?? null));
  }
  for (const service of mine) {
    if (watched.services.has(serviceKey(service))) continue;
    watched.services.add(serviceKey(service));
    if (turn?.startedAt && Date.parse(service.since) >= Date.parse(turn.startedAt) - slack) watched.held.push(service);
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
  if (turn?.over) due(false);
  return found;
}

/** The server of an address marked and not gone to has stopped: one that comes in its place is found afresh. */
export function dropped(watched: Watched, address: Address): void {
  watched.opened.delete(`${address.port}${address.path}`);
  // With nothing else gone to in this Turn, a later one may be.
  if (!watched.opened.size) watched.byService = watched.byReply = false;
}

/** A link that names a file from the working directory's top, as that path; null for an address, a full path, and one that leads out. */
export function relativeFile(href: string): string | null {
  let bare = href.replace(/#.*$/, "").replace(/(:\d+)+$/, "").replace(/^\.\//, "");
  if (!bare || bare.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(bare)) return null;
  try { bare = decodeURIComponent(bare); } catch { /* taken as it is written */ }
  return bare.split("/").includes("..") ? null : bare;
}
/** A page that can be shown as it lies in the working directory. */
export const isWebFile = (path: string): boolean => /\.html?$/i.test(path);
/**
 * Which web file is shown after a Turn that wrote some: the one its reply links to, the last one said first; with no link the one written last, but
 * where several were written at once an index.html before the others, the outermost one. `written` is in the order written.
 */
export function webFile(written: readonly string[], linked: readonly string[]): string | null {
  const pages = written.filter(isWebFile);
  if (!pages.length) return null;
  const index = pages.filter(path => /(^|\/)index\.html?$/i.test(path)).sort((a, b) => a.split("/").length - b.split("/").length)[0];
  return linked.filter(isWebFile).at(-1) ?? index ?? pages.at(-1)!;
}

/**
 * An address found to answer with a page: what is done with it. `busy`: the person is at something that turning to it would get in the way of.
 * Null: nothing, it has been opened already, or a reply has had the last word over a server appearing. A file is asked for only once nothing
 * that runs answers, so a server gone to earlier is not in its way; and a file shown is in the way of neither: a server that appears takes over.
 */
export function take(watched: Watched, from: Found["from"] | "file", address: Address, busy: boolean): "open" | "mark" | null {
  const name = `${address.port}${address.path}`;
  if (watched.opened.has(name) || from === "service" && (watched.byService || watched.byReply) || from === "file" && watched.byFile) return null;
  watched.opened.add(name);
  if (from === "service") watched.byService = true; else if (from === "reply") watched.byReply = true; else watched.byFile = true;
  return busy || watched.touched || watched.left ? "mark" : "open";
}
