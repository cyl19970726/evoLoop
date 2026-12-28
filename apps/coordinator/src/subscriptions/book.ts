// The book of the gateway: one line of JSON for every answer it gave (docs/architecture/subscriptions-today.md). Only read, and of each line only what is counted: where a request
// came from, the account and the key stand there too, and never leave `answerOf`. Nothing here says why something could not be read: the words of an error name files.
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";

/** One line. `end`: a line is written when the answer is over, and says when it began. */
export interface Answer { end: number; by: string; wanted: string | null; thread: string | null; model: string; inputTokens: number; outputTokens: number; outcome: "answered" | "spent" | "canceled" | "failed" }

const HOUR = 3_600_000, MINUTE = 60_000;
/** So far back it is remembered: a whole day in any time zone, also the one that has 25 hours. */
export const KEPT_MS = 25 * HOUR;
/** A line that began this long before may still be written: the lines are nearly in order, and not quite. */
const DISORDER_MS = HOUR;
const CHUNK = 1024 * 1024, MOST_BYTES = 96 * CHUNK, LONGEST_LINE = 256 * 1024, MARK = 64;

/** What the gateway says when an account has nothing left. Too many at once (`rate_limit_error`), or no reason given, is something else. */
const SPENT = new Set(["usage_limit_reached", "exceeded_current_quota_error", "insufficient_balance_error"]);
const FAMILIES = [["codex", /^(codex|gpt|chatgpt)/i], ["claude", /^(claude|anthropic)/i], ["kimi", /^(kimi|moonshot|k\d)/i], ["deepseek", /^deepseek/i]] as const;
/** Which subscription a name of the gateway belongs to; one that is not known goes by its own name. */
const known = (name: string) => FAMILIES.find(([, like]) => like.test(name))?.[0] ?? null;
const plain = (value: unknown): string | null => typeof value === "string" && /^[\w.:@/[\] -]{1,80}$/.test(value) ? value : null;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

/** Null: it makes no sense. */
export function answerOf(line: string): Answer | null {
  let value: Record<string, unknown>;
  try { value = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { t, provider, req, ms, status } = value, name = plain(provider);
  const began = typeof t === "string" && /(Z|[+-]\d\d:?\d\d)$/.test(t) ? Date.parse(t) : NaN;
  if (!Number.isFinite(began) || !name || typeof status !== "number") return null;
  const asked = plain(req), first = asked?.split("/", 1)[0] ?? "", thread = plain(value.native_session);
  return { end: began + Math.min(count(ms), 24 * HOUR), by: known(name) ?? name, wanted: asked === null ? null : known(first) ?? (asked.includes("/") ? first : null), thread, model: (plain(value.served) ?? plain(value.model) ?? "").split("/").at(-1)!,
    // As the service counts: what came out of the cache was read too. Without it the number would be a hundred times too small.
    inputTokens: count(value.in) + count(value.cache_read) + count(value.cache_write), outputTokens: count(value.out),
    // An answer that broke off keeps its 200, and says what went wrong beside it.
    outcome: status === 499 ? "canceled" : SPENT.has(String(value.err_type)) ? "spent" : status === 200 && !value.err && !value.err_type ? "answered" : "failed" };
}

export interface BookRead { answers: readonly Answer[]; /** When it begins, where that is within what is remembered. */ from: number | null; skipped: number }

/** Reads on from where it stopped. Another file in its place, or one that was cut, is read from the beginning of the day again. */
export class GatewayBook {
  private answers: Answer[] = [];
  /** Whether it begins within what is remembered, and then when. */
  private partly = false;
  private from: number | null = null;
  /** For each line left out: about when it was written. */
  private skipped: number[] = [];
  private at: { device: number; file: number; offset: number; /** What stands right before it. */ mark: Buffer } | null = null;
  constructor(readonly path: string, private readonly limits: { chunk?: number; most?: number } = {}) {}

  /** Null: it cannot be read. One at a time: the caller waits for the last one. */
  async read(now: number): Promise<BookRead | null> {
    // A pipe nobody writes to would keep `open` waiting, and with it one of the few threads that read files for the whole service.
    const handle = await open(this.path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
    if (!handle) return null;
    try {
      const stat = await handle.stat(), { size, dev: device, ino: file } = stat;
      if (!stat.isFile()) return null;
      const at = this.at, goesOn = at !== null && at.device === device && at.file === file && size >= at.offset && size - at.offset <= (this.limits.most ?? MOST_BYTES) &&
        at.mark.equals(await piece(handle, at.offset - at.mark.length, at.mark.length));
      let offset = goesOn ? at.offset : 0;
      // Whoever asked before may still hold the list it was given.
      this.answers = this.answers.slice();
      if (!goesOn) {
        this.at = null; this.answers = []; this.skipped = []; this.from = null;
        ({ offset, partly: this.partly } = await this.start(handle, size, now - KEPT_MS - DISORDER_MS));
      }
      offset = await this.forward(handle, offset, size, now);
      if (this.partly && this.from === null && this.answers.length) this.from = this.answers.reduce((first, { end }) => Math.min(first, end), Infinity);
      const length = Math.min(MARK, offset), mark = await piece(handle, offset - length, length);
      // Shorter: it was cut while it was read. The next time begins again.
      this.at = mark.length === length ? { device, file, offset, mark } : null;
      const oldest = now - KEPT_MS;
      this.answers = this.answers.filter(({ end }) => end >= oldest); this.skipped = this.skipped.filter(end => end >= oldest);
      if (this.from !== null && this.from < oldest) { this.from = null; this.partly = false; }
      return { answers: this.answers, from: this.from, skipped: this.skipped.length };
    } catch { this.at = null; return null; }
    finally { await handle.close().catch(() => undefined); }
  }

  /** Where the first line that counts may stand: from the end backward, until a line is older. `partly`: none is, or that would be too much to read. */
  private async start(handle: FileHandle, size: number, oldest: number): Promise<{ offset: number; partly: boolean }> {
    const chunk = this.limits.chunk ?? CHUNK, least = Math.max(0, size - (this.limits.most ?? MOST_BYTES));
    for (let position = size; position > least;) {
      position = Math.max(least, position - chunk);
      const text = (await piece(handle, position, Math.min(chunk, size - position))).toString("utf8"), lines = text.split("\n");
      // The first is cut, unless the file begins there; the last has no end yet, or is in the piece before.
      let first: Answer | null = null;
      for (let line = position ? 1 : 0; !first && line < lines.length - 1; line++) first = answerOf(lines[line]!);
      if (first && first.end < oldest) return { offset: position, partly: false };
    }
    return { offset: least, partly: true };
  }

  private async forward(handle: FileHandle, from: number, size: number, now: number): Promise<number> {
    const chunk = this.limits.chunk ?? CHUNK;
    // `cut`: in the middle of a line, and what is left of it is none.
    let offset = from, position = from, rest = Buffer.alloc(0), last = now, cut = from > 0 && (await piece(handle, from - 1, 1))[0] !== 10;
    while (position < size) {
      const read = await piece(handle, position, Math.min(chunk, size - position));
      if (!read.length) break;
      position += read.length;
      let data = rest.length ? Buffer.concat([rest, read]) : read, end: number;
      while ((end = data.indexOf(10)) >= 0) {
        const line = data.subarray(0, end);
        offset += end + 1; data = data.subarray(end + 1);
        if (cut) { cut = false; continue; }
        if (!line.length) continue;
        const answer = line.length > LONGEST_LINE ? null : answerOf(line.toString("utf8"));
        // A clock a little ahead is no reason to leave it out; a day ahead is.
        if (answer && answer.end <= now + HOUR) { this.answers.push(answer); last = answer.end; } else this.skipped.push(last);
      }
      // A line without an end is not kept in memory for ever.
      if (!cut && data.length > LONGEST_LINE) { this.skipped.push(last); cut = true; }
      if (cut) { offset += data.length; rest = Buffer.alloc(0); } else rest = Buffer.from(data);
    }
    return offset;
  }
}

async function piece(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) { const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled); if (!bytesRead) break; filled += bytesRead; }
  return buffer.subarray(0, filled);
}
