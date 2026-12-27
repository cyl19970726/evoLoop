// What runs on a timer of the computer, outside the service: the list of it, and how each went (docs/architecture/outside-schedules.md). It only reads.
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OutsideRoutine, OutsideRoutines } from "@evoloop/contracts/routine-health";
import { judge } from "./judge.js";
import { readList, type Entry } from "./list.js";
import { launchctlPrint, readBell, readProgram, readResult, readTouched, type BellBook } from "./reads.js";

/** Where the list is: beside the private configuration, under a fixed name. In it, a name an older version does not know would stop that version from starting. */
export const besideConfiguration = (configuration: string | undefined): string | null => configuration ? join(dirname(configuration), "outside-schedules.json") : null;

const DAY = 86_400_000, MOST_BYTES = 256 * 1024, AT_ONCE = 4;
interface Look { list: OutsideRoutines["list"]; wrong: number; entries: Entry[]; items: Map<string, OutsideRoutine>; /** By bell: the times called in the last day that are not on the list. */ notListed: Map<string, string[]> }
const nothing = (list: OutsideRoutines["list"]): Look => ({ list, wrong: 0, entries: [], items: new Map(), notListed: new Map() });

export class OutsideSchedules {
  private kept: { at: number; look: Promise<Look> } | null = null;
  /** Since when a program is gone, and when that was last seen: whoever did not look for a while cannot say that it was gone all the time. */
  private readonly gone = new Map<string, { since: number; seen: number }>();
  private said = "";
  constructor(private readonly deps: { file: string | null; now?: () => number; log?: (line: string) => void; launchctl?: (label: string) => Promise<string>;
    /** One reading starts up to a dozen small programs: so long it serves everybody who asks. */ keepMs?: number }) {}

  /** What this project may see. The caller has checked that the reader belongs to it. */
  async read(projectId: string): Promise<OutsideRoutines> {
    const { list, wrong, entries, items, notListed } = await this.look(), mine = entries.filter(entry => entry.everywhere || entry.project === projectId.toLowerCase());
    const bells = new Set(mine.flatMap(entry => entry.read.bell ?? []));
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
      const { size, mtimeMs } = await stat(this.deps.file);
      if (size > MOST_BYTES) return this.unreadable("longer than 256 KB");
      text = await readFile(this.deps.file, "utf8"); listedAt = mtimeMs;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? nothing("none") : this.unreadable("it cannot be read");
    }
    const list = readList(text);
    if (!list) return this.unreadable("not a list of schedules");
    this.say(list.mistakes && `Some entries of the list of outside schedules have a mistake and are left out: ${list.mistakes}`);

    const books = new Map<string, BellBook | null>(await Promise.all([...list.bells].map(async ([name, bell]) => [name, await readBell(bell, now)] as const)));
    const items = new Map<string, OutsideRoutine>(), left = [...list.entries], labels = new Set(list.entries.flatMap(entry => entry.read.launchd ?? []));
    for (const label of this.gone.keys()) if (!labels.has(label)) this.gone.delete(label);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let entry = left.shift(); entry; entry = left.shift()) items.set(entry.id, await this.one(entry, list, books, now, listedAt)); }));

    const notListed = new Map([...books].map(([name, book]) => [name, [...new Set([...book?.days.values() ?? []].flatMap(called => [...called]
      .filter(([key, { at }]) => at !== null && at >= Math.max(now - DAY, listedAt) && !list.keys.get(name)?.has(key)).map(([key]) => key.slice(0, 64))))].sort()] as const));
    return { list: "read", wrong: list.wrong, entries: list.entries, items, notListed };
  }

  private async one(entry: Entry, list: NonNullable<ReturnType<typeof readList>>, books: Map<string, BellBook | null>, now: number, listedAt: number): Promise<OutsideRoutine> {
    const { read } = entry, name = read.bell;
    const [seen, program] = await Promise.all([read.result ? readResult(read.result, now) : read.touched ? readTouched(read.touched, now) : null,
      read.launchd ? readProgram(read.launchd, this.deps.launchctl ?? launchctlPrint) : null]);
    return judge(entry, { seen, program, goneSince: read.launchd && program ? this.goneSince(read.launchd, program.running, now, entry.lateMinutes * 60_000) : null,
      bell: name === undefined ? null : { bell: list.bells.get(name)!, book: books.get(name) ?? null, keys: list.keys.get(name) ?? new Set() } }, { now, listedAt });
  }

  private goneSince(label: string, running: boolean, now: number, late: number): number | null {
    if (running) { this.gone.delete(label); return null; }
    const before = this.gone.get(label), since = before && now - before.seen <= late ? before.since : now;
    this.gone.set(label, { since, seen: now });
    return since;
  }

  private unreadable(why: string): Look { this.say(`The list of outside schedules makes no sense: ${why}.`); return nothing("unreadable"); }
  /** Once for each new mistake, not at every reading. */
  private say(line: string): void { if (line && line !== this.said) this.deps.log?.(line); this.said = line; }
}
