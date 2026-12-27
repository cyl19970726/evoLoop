// The four ways of seeing how something outside went, all of them only reading (docs/architecture/outside-schedules.md). None throws, and none says why it
// could not read: a path, a line of a log or the words of an error may hold what is private.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { scheduleWallClock, scheduleZoneFormat } from "@evoloop/contracts/scheduling";
import type { Bell } from "./list.js";

/** A clock a little ahead is no reason to know nothing; a day ahead is. */
const AHEAD_MS = 60_000;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** An instant with its own offset. Without one it would be read in the zone of this computer. */
const instant = (value: unknown): number | null => {
  const time = typeof value === "string" && /(Z|[+-]\d\d:?\d\d)$/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
};
const past = (time: number | null, now: number) => time !== null && time <= now + AHEAD_MS ? time : null;

/**
 * The end of a plain file, and when it was last written to. `whole`: from its beginning. A pipe nobody writes to would keep `open` waiting, and with it one of
 * the few threads that read files for the whole service: hence O_NONBLOCK.
 */
export async function tail(path: string, most: number): Promise<{ text: string; whole: boolean; movedAt: number } | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return null;
  try {
    const { size, mtimeMs, ...stat } = await handle.stat();
    if ((stat.mode & 0o170000) !== 0o100000) return null;
    const length = Math.min(size, most), buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) { const { bytesRead } = await handle.read(buffer, filled, length - filled, size - length + filled); if (!bytesRead) break; filled += bytesRead; }
    return { text: buffer.toString("utf8", 0, filled), whole: size <= most, movedAt: mtimeMs };
  } catch { return null; } finally { await handle.close().catch(() => undefined); }
}
async function json(path: string, most: number): Promise<Record<string, unknown> | null> {
  const read = await tail(path, most);
  if (!read?.whole) return null;
  try { const value: unknown = JSON.parse(read.text); return isObject(value) ? value : null; } catch { return null; }
}

export interface Seen { at: number; /** Null: nothing says whether it went well. */ ok: boolean | null; lastGoodAt: number | null }
/** A file it writes its result to: `{ "ok": true, "at": "…+08:00", "last_ok": "…+08:00" }`. Whatever else stands in it is left there. */
export async function readResult(path: string, now: number): Promise<Seen | null> {
  const value = await json(path, 64 * 1024), at = past(instant(value?.at), now);
  return value && at !== null && typeof value.ok === "boolean" ? { at, ok: value.ok, lastGoodAt: past(instant(value.last_ok), now) ?? (value.ok ? at : null) } : null;
}
/** A file that moves whenever it runs. */
export async function readTouched(path: string, now: number): Promise<Seen | null> {
  const at = past((await tail(path, 0))?.movedAt ?? null, now);
  return at === null ? null : { at, ok: null, lastGoodAt: null };
}

export interface Program { running: boolean; /** Null: it never ended, or that is not said. */ lastExit: "good" | "bad" | null }
/**
 * `launchctl print` also prints the environment of the program, where a password may stand. Only whether it runs and whether it ended well leave this function; the rest is not kept,
 * not logged and not in an error, and of a command that failed nothing is said but that it did.
 */
export async function readProgram(label: string, launchctl: (label: string) => Promise<string>): Promise<Program | null> {
  try {
    // One tab: the same words further in belong to something else.
    const printed = await launchctl(label), field = (name: string) => new RegExp(`^\\t${name} = (.+)$`, "m").exec(printed)?.[1];
    const state = field("state"), code = field("last exit code");
    // Killed by a signal it has no code. A code that is no number says that it was lost ("(abandoned)"), but for one that never ended.
    const bad = field("last terminating signal") !== undefined || code !== undefined && code !== "(never exited)" && !/^0\b/.test(code);
    return state === undefined ? null : { running: state === "running", lastExit: bad ? "bad" : code !== undefined && /^0\b/.test(code) ? "good" : null };
  } catch { return null; }
}
export const launchctlPrint = (label: string): Promise<string> => new Promise((done, failed) => {
  if (process.platform !== "darwin") { failed(new Error("not a Mac")); return; }
  execFile("/bin/launchctl", ["print", `gui/${process.getuid!()}/${label}`], { timeout: 1500, maxBuffer: 1024 * 1024, env: {} },
    // The error of the command carries what it printed.
    (error, stdout) => { if (error) failed(new Error("not read")); else done(stdout); });
});

/** The day (YYYY-MM-DD) an instant falls on in the zone of `format`. */
export const dayOf = (format: Intl.DateTimeFormat, time: number): string => {
  const { year, month, day } = scheduleWallClock(format, time);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};
/** `sent`: it arrived. `muted`: the bell is told to keep quiet and sent nothing. `done`: the bell is done with it, and nothing says that it was sent. */
export interface Called { how: "sent" | "given_up" | "muted" | "done"; at: number | null }
const WEIGHT = { done: 0, muted: 1, given_up: 2, sent: 3 };
export interface BellBook {
  /** By day, then by key. */
  days: Map<string, Map<string, Called>>;
  today: string;
  /** Of today it is known who was not called, too: the state says so. */
  todayKnown: boolean;
  /** Of the days before, that is known from here on: where the log begins. Null: of none. */
  knownFrom: number | null;
  /** The log could be read. Without it nothing says what was sent. */
  logRead: boolean;
}
/** Tries after which a bell leaves a time alone. */
const TRIES = 3;
/**
 * What a bell called. Its log, one line of JSON each, says what was sent: `sent` and `muted` with the key `wake:<day>:<key>` or `digest:<day>:<key>`;
 * `wake_given_up` and `digest_given_up` with `key` and `day`. Its state says of today what it is done with (`digests`: day → keys) and what did not
 * arrive (`wakeFails`: day → key → tries), and so who was not called.
 */
export async function readBell(bell: Bell, now: number): Promise<BellBook | null> {
  const [whole, log] = await Promise.all([json(bell.state, 1024 * 1024), tail(bell.log, 4 * 1024 * 1024)]);
  const state = whole && isObject(whole.digests) ? { digests: whole.digests, fails: isObject(whole.wakeFails) ? whole.wakeFails : {} } : null;
  if (!state && !log) return null;
  const days: BellBook["days"] = new Map();
  const put = (day: string, key: string, called: Called) => { const keys = days.get(day) ?? new Map<string, Called>(); days.set(day, keys); const before = keys.get(key); if (!before || WEIGHT[called.how] > WEIGHT[before.how]) keys.set(key, called); };
  let first: number | null = null;
  // A line that makes no sense is passed over; read from the middle, the first one is half a line.
  for (const text of log?.text.split("\n") ?? []) {
    let line: unknown;
    try { line = JSON.parse(text); } catch { continue; }
    if (!isObject(line)) continue;
    const at = past(instant(line.at), now);
    if (at === null) continue;
    first ??= at;
    const sent = (line.event === "sent" || line.event === "muted") && typeof line.key === "string" ? /^(?:wake|digest):(\d{4}-\d\d-\d\d):(.+)$/.exec(line.key) : null;
    if (sent) put(sent[1]!, sent[2]!, { how: line.event as "sent" | "muted", at });
    else if ((line.event === "wake_given_up" || line.event === "digest_given_up") && typeof line.key === "string" && typeof line.day === "string") put(line.day, line.key, { how: "given_up", at });
  }
  for (const [day, keys] of Object.entries(state?.digests ?? {})) for (const key of Array.isArray(keys) ? keys : []) if (typeof key === "string") put(day, key, { how: "done", at: null });
  for (const [day, keys] of Object.entries(state?.fails ?? {})) for (const [key, tries] of Object.entries(isObject(keys) ? keys : {}))
    if (typeof tries === "number" && tries >= TRIES) put(day, key.replace(/^digest:/, ""), { how: "given_up", at: null });
  return { days, today: dayOf(scheduleZoneFormat(bell.timeZone), now), todayKnown: state !== null, knownFrom: first, logRead: log !== null };
}
