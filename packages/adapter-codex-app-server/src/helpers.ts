import { RuntimeServerError } from "@evoloop/contracts/runtime";

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
/** A command that was only just begun when its Turn was stopped may come up a little later. */
const SHOWS_MS = 2_000;
/** How many commands, and how many helpers, are remembered. */
const KEPT = 10_000;
interface Command { helper: string; id: string; from: number; to: number | null }

/** The other Threads an item names: opened, spoken to, waited for. The engine's own entries of its catalogue say it the first way, the older ones the second. */
function namedIn(item: Record<string, unknown>): string[] {
  if (item.type === "subAgentActivity") return text(item.agentThreadId) ? [item.agentThreadId] : [];
  return item.type === "collabAgentToolCall" && Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter(text) : [];
}
const noTurn = (error: unknown) => error instanceof RuntimeServerError && /no active turn/i.test(error.privateNative.message);

/**
 * The helpers a Session's Thread opened. In the engine each is a Thread of its own: interrupting the Turn that opened it leaves it at work, and when
 * its command is stopped it runs that again and goes on writing (seen on 0.170.0). Whose it is and which Turn it runs is only told on the
 * connection, so this is what was heard there. Nor does the engine stop the command of a helper that is interrupted: when each ran is kept, so that what
 * it left can be told from the owner's own. With the adapter, which is a new one after the connection was lost, all of it is gone.
 */
export class Helpers {
  /** By the one that named it: an engine that was started again says of a helper of before only that it is spoken to. */
  private readonly openedBy = new Map<string, string>();
  /** The Turn each Thread runs, those of Sessions as well. */
  private readonly running = new Map<string, string>();
  /** Threads whose helpers are to rest, until they begin another Turn. */
  private readonly stopped = new Set<string>();
  private readonly commands: Command[] = [];
  /** The Threads of Sessions that have helpers at work, as was told last. */
  private told: string[] = [];
  /** `session`: whether a Thread is a Session's own, and so nobody's helper. `changed`: its first helper is at work now, or none is any more. */
  constructor(private readonly interrupt: (threadId: string, turnId: string) => Promise<unknown>, private readonly session: (threadId: string) => boolean,
    private readonly changed: (threadId: string) => void = () => undefined) {}

  notice(method: string, params: Record<string, unknown>): void {
    const threadId = params.threadId, item = record(params.item), turnId = record(params.turn)?.id;
    if (!text(threadId)) return;
    if (item) for (const helper of namedIn(item)) this.named(helper, threadId);
    if (item?.type === "commandExecution" && text(item.id) && !this.session(threadId)) this.command(threadId, item.id, method === "item/completed", item.durationMs);
    if (method === "turn/started" && text(turnId)) { this.stopped.delete(threadId); this.running.set(threadId, turnId); this.look(); this.rest(threadId); }
    if (method === "turn/completed" && text(turnId)) this.over(threadId, turnId);
  }

  /** Asks every helper at work to stop, and each that gets going before the Thread's next Turn. */
  stop(threadId: string): void { this.stopped.add(threadId); for (const helper of this.atWork(threadId)) this.ask(helper); }
  /** The same after its Turn: were another at work by now, the helpers would be that one's. */
  stopAfter(threadId: string): void { if (!this.running.has(threadId)) this.stop(threadId); }
  /**
   * The same whenever somebody asks for it. A Turn the Thread runs meanwhile goes on, and may open others: beside one only those at work now are asked.
   * The answer says whether they have all stopped.
   */
  stopNow(threadId: string): () => boolean {
    if (!this.running.has(threadId)) { this.stop(threadId); return () => !this.working(threadId); }
    const asked = this.atWork(threadId).map(helper => [helper, this.running.get(helper)] as const);
    for (const [helper] of asked) this.ask(helper);
    return () => asked.every(([helper, turnId]) => this.running.get(helper) !== turnId);
  }
  /** The Threads of the Sessions that have helpers at work. */
  busy(): string[] { return this.told; }
  /** Whether a helper of the Thread, or one of theirs, runs a Turn. */
  working(threadId: string): boolean { return this.atWork(threadId).length > 0; }
  /** When each command of the Thread's helpers ran, `null` for one that still does. An end still to come: its helper was stopped, and it may not show yet. */
  ran(threadId: string): Array<[number, number | null]> {
    return this.commands.filter(one => this.openers(one.helper).includes(threadId)).map(one => [one.from, one.to]);
  }
  /** The engine is gone, and its helpers with it; a command one left may not be. */
  clear(): void { for (const [helper, turnId] of [...this.running]) this.over(helper, turnId); this.stopped.clear(); }

  private named(helper: string, by: string): void {
    // A helper also speaks to others of its Session, and to the one that opened it: what is known stays, unless the Session itself says so.
    if (helper === by || this.session(helper) || this.openedBy.get(helper) === by || !this.session(by) && this.openedBy.has(helper)) return;
    this.openedBy.set(helper, by); this.look(); this.rest(helper);
    if (this.openedBy.size > KEPT) this.openedBy.delete(this.openedBy.keys().next().value!);
  }
  private look(): void {
    const before = this.told, now = new Set([...this.running.keys()].flatMap(helper => this.openers(helper).slice(-1)).filter(this.session));
    this.told = [...now];
    for (const threadId of new Set([...before, ...now])) if (before.includes(threadId) !== now.has(threadId)) this.changed(threadId);
  }
  private atWork(threadId: string): string[] { return [...this.running.keys()].filter(helper => this.openers(helper).includes(threadId)); }
  /** Up to its Session, which nobody opened: it may have been named by another before it was known for one. */
  private openers(helper: string): string[] {
    const found: string[] = [];
    for (let at = helper; !this.session(at); at = found.at(-1)!) {
      const next = this.openedBy.get(at);
      if (next === undefined || found.includes(next)) break;
      found.push(next);
    }
    return found;
  }
  private rest(helper: string): void { if (this.running.has(helper) && this.openers(helper).some(opener => this.stopped.has(opener))) this.ask(helper); }
  private ask(helper: string): void {
    const turnId = this.running.get(helper)!;
    // One that runs none any more has stopped, though nobody said so.
    void this.interrupt(helper, turnId).catch(error => { if (noTurn(error)) this.over(helper, turnId); });
  }
  private over(threadId: string, turnId: string): void {
    if (this.running.get(threadId) !== turnId) return;
    this.running.delete(threadId);
    for (const one of this.commands) if (one.helper === threadId) one.to ??= Date.now() + SHOWS_MS;
    this.look();
  }
  private command(helper: string, id: string, over: boolean, durationMs: unknown): void {
    const now = Date.now(), from = over && typeof durationMs === "number" ? now - durationMs : now;
    const known = this.commands.findLast(one => one.helper === helper && one.id === id);
    if (known) { known.from = Math.min(known.from, from); if (over) known.to ??= now; return; }
    // Told after its Turn was over: it is cut off as that was.
    this.commands.push({ helper, id, from, to: over ? now : this.running.has(helper) ? null : now + SHOWS_MS });
    if (this.commands.length > KEPT) this.commands.shift();
  }
}
