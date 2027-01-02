import { realpathSync } from "node:fs";
import { commandPreview, commandWritten, runningTail } from "@evoloop/adapter-codex-app-server";
import type { OwnSessionReviewStepDetail, OwnSessionReviewStepRecord } from "@evoloop/contracts/own-session-store";
import type { WorkspaceEntry, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { kept, readReview } from "./review-words.js";

/** How much is kept: of what it says and thinks, of a command, of the two ends of what that wrote, and of a change. */
const SAYS = 16_000, THINKS = 8_000, GIVEN = 16_000, HEAD = 2_000, TAIL = 6_000, DIFF = 8_000;
/** Of one review: so many steps, and so many characters of what only the reader of one step gets; nothing grows without end. */
const STEPS = 1_000, ROOM = 2_000_000;
const SOON_MS = 1_000, AGAIN_MS = 3_000, LAST_MS = 5_000;
const FULL = "这次审的过程太长，这一步的结果没有存。";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const ends = (text: string): { text: string; cut: boolean } => {
  if (text.length <= HEAD + TAIL) return { text: kept(text, HEAD + TAIL), cut: false };
  // Whole lines at the beginning: half a credential has no shape. The end looks after itself.
  const head = text.slice(0, HEAD), line = head.lastIndexOf("\n");
  return { text: `${kept(line > 0 ? head.slice(0, line) : "", HEAD)}\n…（太长，中间的没有留下）\n${kept(runningTail("", text.slice(-4 * TAIL), TAIL, false).shown, TAIL)}`.trimStart(), cut: true };
};

/** Lines of a file somebody saw: of all of it when there is no range. */
interface Seen { file: string; from: number; to: number }
/** What a command showed of files: those it names itself, and those of a diff it wrote. Anything else is not known. */
export function seenIn(command: string, output: string): Seen[] {
  const seen: Seen[] = [];
  for (const part of command.split(/&&|\|\||[;\n]/)) {
    if (!/^\s*(?:cat|nl|sed|bat)\s/.test(part)) continue;
    const ranges = [...part.matchAll(/(?<![\d,])(\d+),(\d+)p\b/g)].map(found => [Number(found[1]), Number(found[2])] as const);
    // `sed` without a range, `cat x | head`: what it showed of it is not known.
    if (!ranges.length && (/^\s*sed\s/.test(part) || part.includes("|"))) continue;
    for (const word of part.split(/[\s|]+/).slice(1)) {
      const file = word.replace(/^['"]|['"]$/g, "").replace(/^\.\//, "");
      if (!file || file.startsWith("-") || /\d,\d+p$/.test(file)) continue;
      for (const [from, to] of ranges.length ? ranges : [[1, Infinity] as const]) seen.push({ file, from, to });
    }
  }
  if (/\bgit\b[^;&|]*\b(?:diff|show)\b/.test(command)) {
    let file = "";
    for (const line of output.split("\n")) {
      const named = /^\+\+\+ (?:b\/)?(.+?)\t?$/.exec(line), hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (named) file = named[1]!; else if (hunk && file) seen.push({ file, from: Number(hunk[1]), to: Number(hunk[1]) + Number(hunk[2] ?? 1) - 1 });
    }
  }
  return seen;
}

/**
 * What whoever looks at the changes of an own Session does, kept as it goes (docs/architecture/own-sessions.md, 看它怎么审的). The review waits for none of it:
 * what cannot be written is tried again, and at the end given up and said to be missing.
 */
export class ReviewSteps {
  private readonly at = new Map<string, number>();
  private readonly unwritten = new Map<number, OwnSessionReviewStepRecord>();
  private readonly sizes = new Map<number, number>();
  private readonly ran = new Map<number, string>();
  private readonly seen = new Map<number, Seen[]>();
  private readonly names: string[];
  private room = ROOM; private timer: NodeJS.Timeout | undefined; private writing: Promise<void> = Promise.resolve(); private warned = false;
  private readonly first: number; private over = 0;
  /** `soFar`: the last step of the time before, which the service did not see to its end; `copy`: where it works, which is gone afterwards and is not named. */
  constructor(private readonly write: (steps: readonly OwnSessionReviewStepRecord[]) => Promise<void>, copy: string, private last: number, now: string) {
    this.first = last; let real = copy; try { real = realpathSync(copy); } catch { /* as it is */ }
    this.names = [...new Set([real, copy])];
    if (last) this.put(++this.last, { step: { n: this.last, kind: "again", at: now }, detail: null });
  }
  /** Never throws. */
  see(entry: WorkspaceEntry): void {
    try {
      // What is said is there when it is said, and the last of it is the answer itself, which is shown as what was found.
      if ((entry.kind === "message" || entry.kind === "reasoning") && entry.state === "running") return;
      if (entry.kind === "message" && (entry.role !== "assistant" || readReview(entry.body)) || entry.kind === "notice" && entry.label === "Unsupported native item") return;
      let n = this.at.get(entry.id);
      if (n === undefined) {
        if (this.last - this.first >= STEPS) { this.at.set(entry.id, 0); this.put(this.last + 1, { step: { n: this.last + 1, kind: "missing", count: ++this.over }, detail: null }); return; }
        this.at.set(entry.id, n = ++this.last);
      }
      if (n) this.put(n, this.cut(n, entry));
    } catch (error) { this.warn(error); }
  }
  /** What is left is written, if that can be done soon. Never throws. */
  async end(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined;
    let wait: NodeJS.Timeout | undefined;
    await Promise.race([this.flush().then(() => this.unwritten.size ? this.giveUp() : undefined), new Promise<void>(done => { wait = setTimeout(done, LAST_MS); })]);
    clearTimeout(wait);
  }
  /**
   * The step that shows what was found. `ran`: the command it was tried with, as whoever looked wrote it down: the one that is that, else the only one that has it
   * in it. Null `ran`: it was read, and the last time those lines were seen is it. Null when none is known to be it.
   */
  stepOf({ ran, tried, file, line }: { ran: string | null; tried: boolean; file: string | null; line: number | null }): number | null {
    if (tried) {
      const wanted = ran === null ? "" : this.plain(ran.replace(/^\s*(?:`+|\$\s)|`+\s*$/g, "").replace(/(?:…|\.{3})\s*$/, "")), all = [...this.ran];
      if (!wanted) return null;
      const same = all.filter(([, text]) => text === wanted), within = same.length ? same : wanted.length < 6 ? [] : all.filter(([, text]) => text.includes(wanted));
      return new Set(within.map(([, text]) => text)).size === 1 ? within.at(-1)![0] : null;
    }
    return file === null ? null : [...this.seen].filter(([, seen]) => seen.some(one => one.file === file && (line === null || one.from <= line && line <= one.to))).at(-1)?.[0] ?? null;
  }

  private here(text: string): string { return this.names.reduce((left, name) => left.replaceAll(`${name}/`, "").replaceAll(name, "."), text); }
  private clean(text: string, most: number): string { return kept(this.here(text), most); }
  private plain(text: string): string { return oneLine(this.clean(text, GIVEN)); }
  private deep<T>(value: T): T {
    return (typeof value === "string" ? this.clean(value, GIVEN) : Array.isArray(value) ? value.map(one => this.deep(one)) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, this.deep(one)])) : value) as T;
  }
  private cut(n: number, entry: WorkspaceEntry): OwnSessionReviewStepRecord {
    if (entry.kind === "message" || entry.kind === "reasoning") {
      const most = entry.kind === "message" ? SAYS : THINKS, truncated = entry.truncated || entry.body.length > most;
      return { step: { n, kind: "entry", entry: { ...this.deep({ ...entry, body: "" }), body: this.clean(entry.body, most), truncated } }, detail: null };
    }
    if (entry.kind !== "tool") return { step: { n, kind: "entry", entry: this.deep(entry) }, detail: null };
    const { detail, commandText: _, commandTextCut: __, commandStart: ___, outputTail: ____, outputTruncated: _____, files, ...rest } = entry, command = entry.nativeKind === "commandExecution";
    const shown: WorkspaceTool = { ...this.deep(rest), ...files ? { files: files.map(({ diff: _, diffTruncated: __, ...file }) => this.deep(file)) } : {} };
    const given = detail?.input ? command ? commandWritten(detail.input) : detail.input : null, wrote = detail?.output ? ends(this.here(detail.output)) : null;
    if (command && given) {
      // As the engine gave it: one that begins with a shell of its own would lose that as well.
      Object.assign(shown, commandPreview(this.here(detail!.input!)));
      if (entry.state !== "running") { this.ran.set(n, this.plain(given)); this.seen.set(n, seenIn(this.here(given), this.here(detail?.output ?? ""))); }
    } else if (entry.name === "Read file" && entry.state === "completed" && entry.preview) this.seen.set(n, [{ file: entry.preview, from: 1, to: Infinity }]);
    if (!detail) return { step: { n, kind: "entry", entry: shown }, detail: null };
    const change = entry.nativeKind === "fileChange", long = !!given && !change && given.length > GIVEN;
    const diffs = files?.map(({ diff, diffTruncated, ...file }) => ({ ...this.deep(file), ...diff === undefined ? {} : { diff: this.clean(diff, DIFF), diffTruncated: !!diffTruncated || diff.length > DIFF } }));
    const whole: OwnSessionReviewStepDetail = { truncated: entry.truncated || long || !!wrote?.cut || !!diffs?.some(file => file.diffTruncated),
      // The change is in its files.
      detail: { input: given === null || change ? null : this.clean(given, GIVEN), output: wrote?.text ?? null, error: detail.error && this.clean(detail.error, HEAD), resources: detail.resources.slice(0, 50).map(one => this.clean(one, 500)) },
      ...(diffs ? { files: diffs } : {}) };
    const size = JSON.stringify(whole).length, left = this.room + (this.sizes.get(n) ?? 0) - size;
    if (left < 0) return { step: { n, kind: "entry", entry: { ...shown, detailAvailable: false, detailReason: FULL } }, detail: null };
    this.room = left; this.sizes.set(n, size);
    return { step: { n, kind: "entry", entry: shown }, detail: whole };
  }
  private put(n: number, record: OwnSessionReviewStepRecord): void { this.unwritten.set(n, record); this.soon(SOON_MS); }
  private soon(ms: number): void {
    if (!this.timer) { this.timer = setTimeout(() => { this.timer = undefined; void this.flush().then(() => { if (this.unwritten.size) this.soon(AGAIN_MS); }); }, ms); this.timer.unref(); }
  }
  private async send(steps: readonly OwnSessionReviewStepRecord[]): Promise<void> {
    await this.write(steps);
    for (const one of steps) if (this.unwritten.get(one.step.n) === one) this.unwritten.delete(one.step.n);
  }
  /** One after the other: what came later is not written over by what came before. */
  private flush(): Promise<void> {
    return this.writing = this.writing.then(async () => { if (this.unwritten.size) await this.send([...this.unwritten.values()]).catch(error => { this.warn(error); }); });
  }
  /** One of them may be what cannot be written: the others are, and there it says how many are missing. */
  private async giveUp(): Promise<void> {
    const lost: number[] = [];
    for (const one of [...this.unwritten.values()].sort((a, b) => a.step.n - b.step.n)) await this.send([one]).catch(() => { lost.push(one.step.n); });
    // Not once more after this: that it is missing would be written over.
    for (const n of lost) this.unwritten.delete(n);
    const rows = lost.filter(n => !lost.includes(n - 1)).map(n => { let count = 1; while (lost.includes(n + count)) count++; return { step: { n, kind: "missing" as const, count }, detail: null }; });
    if (rows.length) await this.write(rows).catch(error => { this.warn(error); });
  }
  private warn(error: unknown): void {
    if (!this.warned) console.warn(`Steps of a review could not be kept: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`);
    this.warned = true;
  }
}
