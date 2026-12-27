// What runs on a timer of the computer, outside the service: the list of it, and how each went (docs/architecture/outside-schedules.md). It only reads.
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OutsideKnown } from "@evoloop/adapter-postgres/outside-schedules";
import type { OutsideRoutine, OutsideRoutines } from "@evoloop/contracts/routine-health";
import { judge } from "./judge.js";
import { readList, type Entry } from "./list.js";
import { withHistory } from "./remember.js";
import { launchctlPrint, readBell, readProgram, readResult, readTouched, tail, type BellBook } from "./reads.js";

/** Where the list is: beside the private configuration, under a fixed name. In it, a name an older version does not know would stop that version from starting. */
export const besideConfiguration = (configuration: string | undefined): string | null => configuration ? join(dirname(configuration), "outside-schedules.json") : null;

const MINUTE = 60_000, DAY = 86_400_000, MOST_BYTES = 256 * 1024, AT_ONCE = 4, MOST_MS = 3000;
/** Looks that are no further apart than this count as looking all the time: the alerts may be told to go round every five minutes only. */
export const NO_GAP_MS = 6 * MINUTE;
/** With `sources`: by entry that cannot be read, what it is read from. It names files: compared, and never told or written down as it is. `silent`: the timers were asked for them and said nothing. */
export type OwnRoutines = OutsideRoutines & { sources: ReadonlyMap<string, string>; silent: ReadonlySet<string>; critical: ReadonlySet<string>;
  /** Whether this time, which a bell called and the list did not have, is settled: it is on the list now, or was certainly not called for a day. */ settled: (key: string) => boolean; /** When the list was last written. */ listedAt: number };
interface Look { list: OutsideRoutines["list"]; listedAt: number; wrong: number; entries: Entry[]; items: Map<string, OutsideRoutine>; /** By entry that cannot be read: what it is read from. Names files: never given to anybody. */ sources: Map<string, string>; silent: Set<string>; /** By bell: the times called in the last day that are not on the list, since that was last written. */ notListed: Map<string, string[]>; /** By bell. */ settled: Map<string, { listed: (key: string) => boolean; stray: (key: string) => boolean; /** All that it called in the last day is known. */ certain: boolean }> }
const nothing = (list: OutsideRoutines["list"]): Look => ({ list, listedAt: 0, wrong: 0, entries: [], items: new Map(), sources: new Map(), silent: new Set(), notListed: new Map(), settled: new Map() });

export class OutsideSchedules {
  private kept: { at: number; look: Promise<Look> } | null = null;
  /** Readings that did not come back yet, and the look each was started in. */
  private readonly going = new Map<string, { limit: AbortSignal; reading: Promise<unknown> }>();
  /** By entry: since when a program is gone, and when that was last seen: whoever did not look for a while cannot say that it was gone all the time. */
  private readonly gone = new Map<string, { since: number; seen: number }>();
  private said = "";
  constructor(private readonly deps: { file: string | null; /** What is written down of the runs before (watch.ts). */ runs?: (entries: { projectId: string; scheduleId: string }[]) => Promise<Map<string, OutsideKnown>>; now?: () => number; log?: (line: string) => void; launchctl?: (label: string) => Promise<string>;
    /** One reading starts up to a dozen small programs: so long it serves everybody who asks. */ keepMs?: number;
    /** So long a reading may take in all; what is not read by then is not known. */ mostMs?: number }) {}

  /** What this project may see. The caller has checked that the reader belongs to it. */
  async read(projectId: string): Promise<OutsideRoutines> {
    const { entries, said } = await this.of(projectId, entry => entry.everywhere);
    const known = await this.deps.runs?.(entries.map(entry => ({ projectId: entry.project, scheduleId: entry.id })));
    return { ...said, items: said.items.map((item, index) => withHistory(item, known?.get(`${entries[index]!.project} ${item.id}`)?.runs ?? [])) };
  }
  /** What is written down and told for this project (watch.ts), and for no other. */
  async own(projectId: string): Promise<OwnRoutines> {
    const { entries, said } = await this.of(projectId, () => false), { sources, silent, settled, listedAt } = await this.look(), bells = [...new Set(entries.flatMap(entry => entry.read.bell ?? []))].flatMap(bell => settled.get(bell) ?? []);
    return { ...said, silent, listedAt, settled: key => !bells.some(bell => bell.stray(key)) && (bells.some(bell => bell.listed(key)) || bells.every(bell => bell.certain)), sources: new Map(said.items.flatMap(({ id }) => sources.has(id) ? [[id, sources.get(id)!] as const] : [])),
      critical: new Set(entries.flatMap(entry => entry.critical ? [entry.id] : [])) };
  }

  private async of(projectId: string, alsoSees: (entry: Entry) => boolean): Promise<{ entries: Entry[]; said: OutsideRoutines }> {
    const { list, wrong, entries, items, notListed } = await this.look(), own = (entry: Entry) => entry.project === projectId.toLowerCase(), mine = entries.filter(entry => own(entry) || alsoSees(entry));
    // What else a bell calls concerns only those whose bell it is.
    const bells = new Set(entries.filter(own).flatMap(entry => entry.read.bell ?? []));
    return { entries: mine, said: { list, wrong, notListed: [...bells].flatMap(bell => notListed.get(bell) ?? []), items: mine.map(entry => items.get(entry.id)!) } };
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
    // What a bell calls waits for the bell; the others do not.
    const reading = Promise.all([...list.bells].map(async ([name, bell]) => [name, await this.inTime(limit, `bell ${bell.state} ${bell.log}`, () => readBell(bell, now)) ?? null] as const));
    const called = list.entries.filter(entry => entry.read.bell !== undefined), items = new Map<string, OutsideRoutine>(), sources = new Map<string, string>(), answered = new Set<string>(), left = list.entries.filter(entry => entry.read.bell === undefined), ids = new Set(list.entries.map(entry => entry.id));
    for (const id of this.gone.keys()) if (!ids.has(id)) this.gone.delete(id);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let entry = left.shift(); entry; entry = left.shift()) items.set(entry.id, await this.one(entry, now, listedAt, { limit, programs, sources, answered })); }));
    const books = new Map<string, BellBook | null>(await reading);
    for (const entry of called) {
      const name = entry.read.bell!;
      items.set(entry.id, judge(entry, { seen: null, program: null, goneSince: null, bell: { bell: list.bells.get(name)!, book: books.get(name) ?? null, keys: list.keys.get(name) ?? new Set() } }, { now, listedAt }));
      if (items.get(entry.id)!.why === "unreadable") sources.set(entry.id, `bell ${name}`);
    }
    // When the timers answer for none of several, it is the timers that cannot be read, and that is one thing.
    if (!answered.size && new Set(list.entries.flatMap(({ read }) => read.launchd ?? [])).size > 1) for (const [id, source] of sources) if (source.startsWith("launchd ")) sources.set(id, "launchd");

    // An hour more than a day: one that is called every day then never leaves the list for a moment.
    const dayAgo = now - DAY - 60 * MINUTE, strays = (name: string, from: number) => [...new Set([...books.get(name)?.days.values() ?? []].flatMap(called => [...called]
      .filter(([key, { at }]) => at !== null && at >= from && !list.keys.get(name)?.has(key)).map(([key]) => key.slice(0, 64))))].sort();
    const notListed = new Map([...books.keys()].map(name => [name, strays(name, Math.max(dayAgo, listedAt))] as const)), settled = new Map([...books].map(([name, book]) => {
      const known = new Set([...list.keys.get(name) ?? []].map(key => key.slice(0, 64))), called = new Set(strays(name, dayAgo)), certain = !!book?.logRead && book.todayKnown && book.knownFrom !== null && book.knownFrom <= dayAgo;
      return [name, { listed: (key: string) => known.has(key), stray: (key: string) => called.has(key), certain }] as const;
    }));
    return { list: "read", listedAt, wrong: list.wrong, entries: list.entries, items, sources, notListed, settled, silent: new Set(list.entries.flatMap(({ id, read }) => read.launchd && !answered.has(read.launchd) ? [id] : [])) };
  }

  private async one(entry: Entry, now: number, listedAt: number, { limit, programs, sources, answered }: { limit: AbortSignal; programs: AbortSignal; sources: Map<string, string>; answered: Set<string> }): Promise<OutsideRoutine> {
    const { result, touched, launchd } = entry.read;
    // The program first: one that ends in between has then written its result when that is read.
    const program = launchd ? await this.inTime(programs, `launchd ${launchd}`, () => readProgram(launchd, this.deps.launchctl ?? launchctlPrint)) : null;
    const seen = (result ? await this.inTime(limit, `result ${result}`, () => readResult(result, now)) : touched ? await this.inTime(limit, `touched ${touched}`, () => readTouched(touched, now)) : null) ?? null;
    if (program) answered.add(launchd!);
    const item = judge(entry, { seen, program: program ?? null, noAnswer: program === undefined, goneSince: program ? this.goneSince(entry.id, program.running, now, entry.lateMinutes * MINUTE) : null, bell: null }, { now, listedAt });
    if (item.why === "unreadable") sources.set(entry.id, !seen && (result ?? touched) ? `file ${result ?? touched}` : `launchd ${launchd}`);
    return item;
  }

  /**
   * Undefined when it does not come back in time. Before it does it is not started a second time, and a later look does not wait for it: what hangs may hold one of
   * the few threads that read files for the whole service, and one of the places here.
   */
  private async inTime<T>(limit: AbortSignal, name: string, start: () => Promise<T | null>): Promise<T | null | undefined> {
    const before = this.going.get(name);
    if (limit.aborted || before && before.limit !== limit) return undefined;
    const reading = before?.reading as Promise<T | null> | undefined ?? start().finally(() => { this.going.delete(name); });
    this.going.set(name, { limit, reading });
    let over: (() => void) | undefined;
    try { return await Promise.race([reading, new Promise<undefined>(done => { over = () => done(undefined); limit.addEventListener("abort", over); })]); }
    finally { limit.removeEventListener("abort", over!); }
  }

  private goneSince(id: string, running: boolean, now: number, late: number): number | null {
    if (running) { this.gone.delete(id); return null; }
    const before = this.gone.get(id), since = before && now - before.seen <= Math.max(late, NO_GAP_MS) ? before.since : now;
    this.gone.set(id, { since, seen: now });
    return since;
  }

  private unreadable(why: string): Look { this.say(`The list of outside schedules makes no sense: ${why}.`); return nothing("unreadable"); }
  /** Once for each new mistake, not at every reading. */
  private say(line: string): void { if (line && line !== this.said) this.deps.log?.(line); this.said = line; }
}
