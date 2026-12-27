// What runs on a timer of the computer, outside the service: the list of it, and how each went (docs/architecture/outside-schedules.md). It only reads.
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OutsideRoutine, OutsideRoutines } from "@evoloop/contracts/routine-health";
import { judge } from "./judge.js";
import { readList, type Entry } from "./list.js";
import { launchctlPrint, readBell, readProgram, readResult, readTouched, tail, type BellBook } from "./reads.js";

/** Where the list is: beside the private configuration, under a fixed name. In it, a name an older version does not know would stop that version from starting. */
export const besideConfiguration = (configuration: string | undefined): string | null => configuration ? join(dirname(configuration), "outside-schedules.json") : null;

const DAY = 86_400_000, MOST_BYTES = 256 * 1024, AT_ONCE = 4, MOST_MS = 3000;
interface Look { list: OutsideRoutines["list"]; wrong: number; entries: Entry[]; items: Map<string, OutsideRoutine>; /** By bell: the times called in the last day that are not on the list. */ notListed: Map<string, string[]> }
const nothing = (list: OutsideRoutines["list"]): Look => ({ list, wrong: 0, entries: [], items: new Map(), notListed: new Map() });

export class OutsideSchedules {
  private kept: { at: number; look: Promise<Look> } | null = null;
  /** Readings that did not come back yet, and the look each was started in. */
  private readonly going = new Map<string, { limit: AbortSignal; reading: Promise<unknown> }>();
  /** By entry: since when a program is gone, and when that was last seen: whoever did not look for a while cannot say that it was gone all the time. */
  private readonly gone = new Map<string, { since: number; seen: number }>();
  private said = "";
  constructor(private readonly deps: { file: string | null; now?: () => number; log?: (line: string) => void; launchctl?: (label: string) => Promise<string>;
    /** One reading starts up to a dozen small programs: so long it serves everybody who asks. */ keepMs?: number;
    /** So long a reading may take in all; what is not read by then is not known. */ mostMs?: number }) {}

  /** What this project may see. The caller has checked that the reader belongs to it. */
  async read(projectId: string): Promise<OutsideRoutines> {
    const { list, wrong, entries, items, notListed } = await this.look(), own = (entry: Entry) => entry.project === projectId.toLowerCase(), mine = entries.filter(entry => entry.everywhere || own(entry));
    // What else a bell calls concerns only those whose bell it is.
    const bells = new Set(entries.filter(own).flatMap(entry => entry.read.bell ?? []));
    return { list, wrong, notListed: [...bells].flatMap(bell => notListed.get(bell) ?? []), items: mine.map(entry => items.get(entry.id)!) };
  }

  private look(): Promise<Look> {
    const now = this.deps.now?.() ?? Date.now();
    if (!this.kept || now - this.kept.at >= (this.deps.keepMs ?? 15_000) || now < this.kept.at) this.kept = { at: now,
      // What stands beside it, the schedules of the service, is given whatever happens here. The error is not logged: it may name a file.
      look: this.lookNow(now).catch(() => this.unreadable("reading it failed")) };
    return this.kept.look;
  }

  private async lookNow(now: number): Promise<Look> {
    if (!this.deps.file) return nothing("none");
    let text: string, listedAt: number;
    try {
      if (!(await stat(this.deps.file)).isFile()) return this.unreadable("not a plain file");
      const file = await tail(this.deps.file, MOST_BYTES);
      if (!file?.whole) return this.unreadable(file ? "longer than 256 KB" : "it cannot be read");
      ({ text, movedAt: listedAt } = file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? nothing("none") : this.unreadable("it cannot be read");
    }
    const list = readList(text);
    if (!list) return this.unreadable("not a list of schedules");
    this.say(list.mistakes && `Some entries of the list of outside schedules have a mistake and are left out: ${list.mistakes}`);

    // The timers have half of the time: when they do not answer, there is still some for the files.
    const most = this.deps.mostMs ?? MOST_MS, limit = AbortSignal.timeout(most), programs = AbortSignal.timeout(most / 2);
    const books = new Map<string, BellBook | null>(await Promise.all([...list.bells].map(async ([name, bell]) => [name, await this.inTime(limit, `bell ${bell.state} ${bell.log}`, () => readBell(bell, now))] as const)));
    const items = new Map<string, OutsideRoutine>(), left = [...list.entries], ids = new Set(list.entries.map(entry => entry.id));
    for (const id of this.gone.keys()) if (!ids.has(id)) this.gone.delete(id);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let entry = left.shift(); entry; entry = left.shift()) items.set(entry.id, await this.one(entry, list, books, now, listedAt, { limit, programs })); }));

    const notListed = new Map([...books].map(([name, book]) => [name, [...new Set([...book?.days.values() ?? []].flatMap(called => [...called]
      .filter(([key, { at }]) => at !== null && at >= Math.max(now - DAY, listedAt) && !list.keys.get(name)?.has(key)).map(([key]) => key.slice(0, 64))))].sort()] as const));
    return { list: "read", wrong: list.wrong, entries: list.entries, items, notListed };
  }

  private async one(entry: Entry, list: NonNullable<ReturnType<typeof readList>>, books: Map<string, BellBook | null>, now: number, listedAt: number, { limit, programs }: { limit: AbortSignal; programs: AbortSignal }): Promise<OutsideRoutine> {
    const { read } = entry, name = read.bell, { result, touched, launchd } = read;
    // The program first: one that ends in between has then written its result when that is read.
    const program = launchd ? await this.inTime(programs, `launchd ${launchd}`, () => readProgram(launchd, this.deps.launchctl ?? launchctlPrint)) : null;
    const seen = result ? await this.inTime(limit, `result ${result}`, () => readResult(result, now)) : touched ? await this.inTime(limit, `touched ${touched}`, () => readTouched(touched, now)) : null;
    return judge(entry, { seen, program, goneSince: program ? this.goneSince(entry.id, program.running, now, entry.lateMinutes * 60_000) : null,
      bell: name === undefined ? null : { bell: list.bells.get(name)!, book: books.get(name) ?? null, keys: list.keys.get(name) ?? new Set() } }, { now, listedAt });
  }

  /**
   * Null when it does not come back in time. Before it does it is not started a second time, and a later look does not wait for it: what hangs may hold one of
   * the few threads that read files for the whole service, and one of the places here.
   */
  private async inTime<T>(limit: AbortSignal, name: string, start: () => Promise<T | null>): Promise<T | null> {
    const before = this.going.get(name);
    if (limit.aborted || before && before.limit !== limit) return null;
    const reading = before?.reading as Promise<T | null> | undefined ?? start().finally(() => { this.going.delete(name); });
    this.going.set(name, { limit, reading });
    let over: (() => void) | undefined;
    try { return await Promise.race([reading, new Promise<null>(done => { over = () => done(null); limit.addEventListener("abort", over); })]); }
    finally { limit.removeEventListener("abort", over!); }
  }

  private goneSince(id: string, running: boolean, now: number, late: number): number | null {
    if (running) { this.gone.delete(id); return null; }
    const before = this.gone.get(id), since = before && now - before.seen <= late ? before.since : now;
    this.gone.set(id, { since, seen: now });
    return since;
  }

  private unreadable(why: string): Look { this.say(`The list of outside schedules makes no sense: ${why}.`); return nothing("unreadable"); }
  /** Once for each new mistake, not at every reading. */
  private say(line: string): void { if (line && line !== this.said) this.deps.log?.(line); this.said = line; }
}
