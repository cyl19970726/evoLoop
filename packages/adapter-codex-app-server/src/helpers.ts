import { RuntimeServerError, type RuntimeHelper } from "@evoloop/contracts/runtime";
import { commandPreview, redactSecrets } from "./workspace-map.js";

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
/** A command that was only just begun when its Turn was stopped may come up a little later. */
const SHOWS_MS = 2_000;
/** How many commands, and how many helpers, are remembered. */
const KEPT = 10_000;
/** `line`: as a page may show it. */
interface Command { helper: string; id: string; line: string; from: number; to: number | null }
/** `endedAs`: which of all that was heard its end was. `given`: its Session waited for it and was given what it answered, though its end was not told yet. */
type Work = Omit<RuntimeHelper, "id" | "runs"> & { turnId: string; endedAs: number; given: boolean };
/** What a helper was asked, or why it failed, at most and without credentials: it is there to tell one from another. */
const ASKED = 400;
const shown = (words: string) => redactSecrets(words).slice(0, ASKED);
/** Whether it is a tool the model used, whose result it is given. The rest is words, and that a helper is over, which is told whatever the model does. */
const isTool = (item: Record<string, unknown>) => !["agentMessage", "reasoning", "plan", "userMessage"].includes(String(item.type)) && !(item.type === "subAgentActivity" && item.kind === "completed");
const wordsOf = (item: Record<string, unknown>) => (Array.isArray(item.content) ? item.content : []).map(part => record(part)?.text).filter(text).join("\n").trim();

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
  /** By helper: what it does now, or did last. */
  private readonly works = new Map<string, Work>();
  /** Which of all that was heard the end of the last tool of a Session's Turn was, or of the last request to its model. What the model says after that is asked for
   * anew, with whatever ended before then in front of it. */
  private readonly askedAnew = new Map<string, number>();
  /** By the Thread of a Session: what it had used in all when that was told last, and which of all that was heard the last thought or remark on the way was. */
  private readonly used = new Map<string, string>();
  private readonly remarked = new Map<string, number>();
  private heard = 0;
  /** The Threads of Sessions that have helpers at work, as was told last. */
  private told: string[] = [];
  /** `session`: whether a Thread is a Session's own, and so nobody's helper. `changed`: one of its helpers began or is over, or the last of all is. */
  constructor(private readonly interrupt: (threadId: string, turnId: string) => Promise<unknown>, private readonly session: (threadId: string) => boolean,
    private readonly changed: (threadId: string) => void = () => undefined) {}

  notice(method: string, params: Record<string, unknown>): void {
    const threadId = params.threadId, item = record(params.item), turnId = record(params.turn)?.id;
    if (!text(threadId)) return;
    this.heard += 1;
    if (item) for (const helper of namedIn(item)) this.named(helper, threadId);
    if (item?.type === "commandExecution" && text(item.id) && !this.session(threadId)) this.command(threadId, item.id, item.command, method === "item/completed", item.durationMs);
    if (method === "thread/tokenUsage/updated" && this.session(threadId)) this.requestOver(threadId, JSON.stringify(record(params.tokenUsage)?.total ?? null));
    if (item && this.session(threadId)) this.read(threadId, method, item);
    if (item?.type === "userMessage") { const work = this.works.get(threadId); if (work && work.asked === null) work.asked = shown(wordsOf(item)) || null; }
    if (method === "turn/started" && text(turnId)) {
      this.stopped.delete(threadId); this.running.set(threadId, turnId);
      if (this.session(threadId)) this.begun(threadId); else this.works.set(threadId, { turnId, asked: null, state: "working", startedAt: Date.now(), endedAt: null, problem: null, unread: false, rested: false, endedAs: 0, given: false });
      this.look(threadId); this.rest(threadId);
    }
    if (method === "turn/completed" && text(turnId)) { const turn = record(params.turn)!; this.over(threadId, turnId, turn.status === "completed" ? "done" : turn.status === "failed" ? "failed" : "stopped", record(turn.error)?.message); }
  }
  /**
   * Those the Thread itself opened, as they came: every one at work, and those that are over, until the Thread begins a Turn with none at work.
   * The engine puts what a helper answered into the Thread that opened it and begins no Turn for it (seen on 0.170.0), so one may be `unread`.
   */
  of(threadId: string): RuntimeHelper[] {
    return [...this.works].filter(([helper]) => this.openedBy.get(helper) === threadId && !this.session(helper)).map(([id, { asked, state, startedAt, endedAt, problem, unread, rested }]) => ({ id, asked, state, startedAt, endedAt, problem, unread, rested, runs: state === "working" ? this.runs(id) : null }));
  }

  /** The command it began last of those that still run; null while it thinks, or writes. */
  private runs(helper: string): RuntimeHelper["runs"] { const one = this.commands.findLast(one => one.helper === helper && one.to === null); return one?.line ? { command: one.line, startedAt: one.from } : null; }

  /**
   * Asks every helper at work to stop, and each that gets going before the Thread's next Turn. Those already over are `rested` with them: the one at work
   * may be a helper's own, which its Session never hears of.
   */
  stop(threadId: string): void {
    this.stopped.add(threadId);
    for (const [helper, work] of this.works) if (work.endedAt !== null && this.openers(helper).includes(threadId)) work.rested = true;
    for (const helper of this.atWork(threadId)) this.ask(helper);
  }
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
  clear(): void { for (const [helper, turnId] of [...this.running]) this.over(helper, turnId, "failed", "引擎断了"); this.stopped.clear(); }

  /**
   * Told at the end of each request, after the tools it opened (seen on 0.170.0); not every provider counts. With no more used than before it was not
   * answered to its end: the engine cut it short because a helper had answered, which it does only after a thought or a remark on the way; or the connection
   * broke, and then the same is asked again without what a helper answered meanwhile. A first count says neither.
   */
  private requestOver(threadId: string, total: string): void {
    const before = this.used.get(threadId), at = before !== undefined && before !== total ? this.heard : this.remarked.get(threadId);
    this.used.set(threadId, total);
    if (at !== undefined) this.askedAnew.set(threadId, Math.max(at, this.askedAnew.get(threadId) ?? 0));
  }
  /** What the Session's Turn has had before it. Only what its model says once it was asked anew shows that: what it says in the same breath does not. */
  private read(threadId: string, method: string, item: Record<string, unknown>): void {
    if (method === "item/completed" && isTool(item)) {
      this.askedAnew.set(threadId, this.heard);
      // The end of the wait and that of the helper come on two Threads, a millisecond apart (seen on 0.170.0): nothing says which is first.
      if (item.tool === "wait") for (const [helper, now] of Object.entries(record(item.agentsStates) ?? {})) {
        const work = this.works.get(helper);
        if (work && ["completed", "errored", "interrupted", "shutdown"].includes(String(record(now)?.status))) work.given = true;
      }
    }
    if (method === "item/completed" && (item.type === "reasoning" || item.type === "agentMessage" && text(item.phase) && item.phase !== "final_answer")) this.remarked.set(threadId, this.heard);
    const at = this.askedAnew.get(threadId);
    if (method === "item/started" && (item.type === "agentMessage" || item.type === "reasoning") && at !== undefined)
      for (const [helper, work] of this.works) if (this.openedBy.get(helper) === threadId && work.endedAt !== null && work.endedAs < at) work.unread = false;
  }
  /** Its Turn has all of them before it. They are still named beside one that is at work. */
  private begun(threadId: string): void {
    const its = [...this.works].filter(([helper]) => this.openedBy.get(helper) === threadId), busy = this.working(threadId);
    this.askedAnew.delete(threadId); this.remarked.delete(threadId);
    for (const [helper, work] of its) if (work.endedAt !== null) if (busy) work.unread = false; else this.works.delete(helper);
  }

  private named(helper: string, by: string): void {
    // A helper also speaks to others of its Session, and to the one that opened it: what is known stays, unless the Session itself says so.
    if (helper === by || this.session(helper) || this.openedBy.get(helper) === by || !this.session(by) && this.openedBy.has(helper)) return;
    this.openedBy.set(helper, by); this.look(helper); this.rest(helper);
    if (this.openedBy.size > KEPT) this.openedBy.delete(this.openedBy.keys().next().value!);
  }
  /** `about`: the Thread that something was just heard of. */
  private look(about: string): void {
    const before = this.told, now = new Set([...this.running.keys()].flatMap(helper => this.openers(helper).slice(-1)).filter(this.session));
    this.told = [...now];
    const by = this.works.has(about) ? this.openedBy.get(about) : undefined;
    for (const threadId of new Set([...before, ...now, ...by !== undefined && this.session(by) ? [by] : []]))
      if (threadId === by || before.includes(threadId) !== now.has(threadId)) this.changed(threadId);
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
    const turnId = this.running.get(helper)!, work = this.works.get(helper); if (work) work.rested = true;
    // One that runs none any more has stopped, though nobody said so.
    void this.interrupt(helper, turnId).catch(error => { if (noTurn(error)) this.over(helper, turnId, "stopped"); });
  }
  private over(threadId: string, turnId: string, state: "done" | "failed" | "stopped", problem?: unknown): void {
    if (this.running.get(threadId) !== turnId) return;
    this.running.delete(threadId);
    const work = this.works.get(threadId);
    if (work?.turnId === turnId) {
      Object.assign(work, { state, endedAt: Date.now(), endedAs: work.given ? 0 : this.heard, unread: true, problem: state === "failed" && text(problem) ? shown(problem) : null });
      // Nobody was ever told whose it is, or its Session is not driven here: it is only kept for a while.
      if (this.works.size > KEPT) for (const [helper, one] of this.works) if (one.endedAt !== null) { this.works.delete(helper); break; }
    }
    for (const one of this.commands) if (one.helper === threadId) one.to ??= Date.now() + SHOWS_MS;
    this.look(threadId);
  }
  private command(helper: string, id: string, command: unknown, over: boolean, durationMs: unknown): void {
    const now = Date.now(), from = over && typeof durationMs === "number" ? now - durationMs : now;
    const known = this.commands.findLast(one => one.helper === helper && one.id === id);
    if (known) { known.from = Math.min(known.from, from); if (over) known.to ??= now; return; }
    // Told after its Turn was over: it is cut off as that was.
    this.commands.push({ helper, id, line: commandPreview(command).preview, from, to: over ? now : this.running.has(helper) ? null : now + SHOWS_MS });
    if (this.commands.length > KEPT) this.commands.shift();
  }
}
