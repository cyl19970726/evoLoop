// What the turn observer recognises in one settled Turn's native items (docs/architecture/group-assistant-harness.md §4). Pure functions:
// no command text or full output leaves here, only the recognised fields.
import type { PlatformRecognizer } from "./configuration.js";

/** One call to the platform as its output reports it. */
export interface PlatformResult {
  source: "envelope" | "pattern";
  ok: boolean;
  /** The platform's error code; for a rejection without one, `HTTP_<status>`; null for a success. */
  code: string | null;
  operation: string | null; orderRef: string | null; accountRef: string | null; step: string | null;
  httpStatus: number | null; write: boolean;
}
/** One command the Turn ran; startedAt is when it started, when the runtime said (else null). */
export interface CommandRecord { command: string; output: string; exitCode: number | null; startedAt?: string | null }
/** One incoming group message the group assistant read in this Turn (a wx-cli event page in its read command's output). */
/**
 * An incoming group message a read command printed; readAt is when that read started (null when the runtime did not say); sentAt is when the
 * message itself was written, from the event's `message.create_time` (unix seconds; null when absent). `verified`: it came from a plain read
 * command (one `wechat.py read`, no pipes, lists, substitutions, redirections or comments) whose whole output was one JSON page; only such a
 * message can answer a decision request (群里作答).
 */
export interface IncomingEvent { cursor: string; sender: string | null; text: string; readAt?: string | null; sentAt?: string | null; verified?: boolean }
export interface TurnFacts {
  itemCount: number; commands: CommandRecord[]; platform: PlatformResult[];
  /** Incoming messages from the group read commands, in cursor order, each cursor once. */
  incoming: IncomingEvent[];
  /** Commands that sent to the group directly, not through the send gate. */
  directSends: number;
  /** Of those that ended well, when each was sent: when the command started, else when it ended, null when the runtime said neither. */
  directSentAt: Array<string | null>;
}
export interface WechatCommands { readCommand: string; sendCommand: string }

/** The standard line a platform CLI prints for each call (§8): `EVOLOOP-PLATFORM {"op","ok","code","status","order","account","step","write"}`. */
export const ENVELOPE_PREFIX = "EVOLOOP-PLATFORM ";
const CODE = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/;
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown, max: number): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) value = String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
const status = (value: unknown): number | null => {
  const n = typeof value === "string" && /^\d{3}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;
};
/** A rejection's code as the card keys it: the platform's code when it is a well-formed token, else the HTTP status, else none. */
export function rejectionCode(code: unknown, httpStatus: number | null): string | null {
  const given = text(code, 100);
  if (given && CODE.test(given)) return given;
  return httpStatus !== null && httpStatus >= 400 ? `HTTP_${httpStatus}` : null;
}

/** A command item's text and output, for both shapes the native runtime uses (string or argument list). */
export function commandOf(item: unknown): CommandRecord | null {
  const x = object(item);
  if (x?.type !== "commandExecution") return null;
  const command = typeof x.command === "string" ? x.command : Array.isArray(x.command) ? x.command.filter(part => typeof part === "string").join(" ") : "";
  const output = typeof x.aggregatedOutput === "string" ? x.aggregatedOutput : "";
  const exitCode = typeof x.exitCode === "number" && Number.isSafeInteger(x.exitCode) ? x.exitCode : null;
  // The start, else the end: a message the read returned was there no later than either, so neither makes a reply look later than it was read.
  // Before the year 10000: a later one is no time, and the database would not take how it is written.
  const ms = [x.startedAtMs, x.completedAtMs].find(v => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v < 253_402_300_800_000) as number | undefined;
  return { command, output, exitCode, startedAt: ms === undefined ? null : new Date(ms).toISOString() };
}

/** Every standard line in one output, in order. A malformed line is skipped, not guessed. */
export function envelopeResults(output: string): PlatformResult[] {
  const results: PlatformResult[] = [];
  for (const line of output.split(/\r?\n/)) {
    const start = line.indexOf(ENVELOPE_PREFIX);
    if (start < 0) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(line.slice(start + ENVELOPE_PREFIX.length)); } catch { continue; }
    const x = object(parsed);
    if (!x || typeof x.ok !== "boolean") continue;
    const httpStatus = status(x.status);
    const code = x.ok ? null : rejectionCode(x.code, httpStatus);
    if (!x.ok && !code) continue;
    results.push({ source: "envelope", ok: x.ok, code, operation: text(x.op, 200), orderRef: text(x.order, 200), accountRef: text(x.account, 320),
      step: text(x.step, 200), httpStatus, write: x.write === true });
  }
  return results;
}

/** Rejections the configured patterns find in one command's output; only used for output that carries no standard line. */
export function patternResults(record: CommandRecord, recognizers: readonly PlatformRecognizer[]): PlatformResult[] {
  const results: PlatformResult[] = [];
  for (const recognizer of recognizers) {
    if (recognizer.command && !new RegExp(recognizer.command, "u").test(record.command)) continue;
    for (const match of record.output.matchAll(new RegExp(recognizer.pattern, "gu"))) {
      const groups = match.groups ?? {};
      const httpStatus = status(groups.status);
      const code = rejectionCode(groups.code, httpStatus);
      if (!code) continue;
      results.push({ source: "pattern", ok: false, code, operation: text(groups.op, 200), orderRef: text(groups.order, 200), accountRef: text(groups.account, 320),
        step: null, httpStatus, write: recognizer.write });
      if (results.length >= 50) return results;
    }
  }
  return results;
}

/** The JSON documents in one output: the whole output, else each line that is one object. */
function jsonDocuments(output: string): unknown[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  try { return [JSON.parse(trimmed)]; } catch { /* several documents or noise around one */ }
  const documents: unknown[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try { documents.push(JSON.parse(t)); } catch { /* not a document */ }
  }
  return documents;
}
/** Incoming text events of wx-cli event pages: `events[].{cursor,direction,kind,message.{sender,text|content}}`, at the top or under `result`/`data`. Edits are not new messages. */
export function incomingEvents(output: string): IncomingEvent[] {
  const events: IncomingEvent[] = [];
  for (const document of jsonDocuments(output)) {
    const page = object(document);
    const list = [page?.events, object(page?.result)?.events, object(page?.data)?.events].find(Array.isArray) as unknown[] | undefined;
    for (const raw of list ?? []) {
      const event = object(raw), message = object(event?.message);
      if (!event || event.direction !== "incoming" || event.kind === "message_updated") continue;
      const cursor = typeof event.cursor === "number" || typeof event.cursor === "string" ? String(event.cursor) : null;
      const body = typeof message?.text === "string" ? message.text : typeof message?.content === "string" ? message.content : null;
      if (!cursor || !body?.trim()) continue;
      events.push({ cursor, sender: typeof message?.sender === "string" && message.sender ? message.sender : null, text: body, sentAt: unixSeconds(message?.create_time) });
    }
  }
  return events;
}
const unixSeconds = (value: unknown): string | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{9,11}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 1_000_000_000 && n < 10_000_000_000 ? new Date(n * 1000).toISOString() : null;
};

/**
 * One shell word decoded the way the shell reads it: '…' literal, "…" with \" \\ \$ \` escapes, \x outside quotes; adjacent pieces join, so the
 * single-quote escapes shlex writes ('"'"' and '\'') come out as one quote. Null when it is not exactly one word (unbalanced quotes, or more).
 */
function oneShellWord(text: string): string | null {
  let out = "", i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/u.test(c)) return text.slice(i).trim() ? null : out;
    if (c === "'") { const end = text.indexOf("'", i + 1); if (end < 0) return null; out += text.slice(i + 1, end); i = end + 1; continue; }
    if (c === '"') {
      i++;
      for (;;) {
        if (i >= text.length) return null;
        const d = text[i]!;
        if (d === '"') { i++; break; }
        if (d === "\\" && i + 1 < text.length && '"\\$`'.includes(text[i + 1]!)) { out += text[i + 1]; i += 2; continue; }
        out += d; i++;
      }
      continue;
    }
    if (c === "\\") { if (i + 1 >= text.length) return null; out += text[i + 1]; i += 2; continue; }
    out += c; i++;
  }
  return out;
}
/** The command a shell wrapper runs (`/bin/zsh -lc '…'`, quoted as shlex quotes it), or the command itself. */
export function unwrapShell(command: string): string {
  const wrapper = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+/u.exec(command.trim());
  if (!wrapper) return command.trim();
  const inner = oneShellWord(command.trim().slice(wrapper[0].length));
  return (inner ?? command).trim();
}
/**
 * The words of a command as the shell splits and unquotes them; null when its quotes do not close. An operator outside quotes (; | & < > ( ))
 * ends a word and is a word of its own, so `--id g; cat x` names g.
 */
export function shellWords(text: string): string[] | null {
  const words: string[] = [];
  let rest = text.trim();
  while (rest) {
    const operator = /^[;|&<>()]+/u.exec(rest);
    if (operator) { words.push(operator[0]); rest = rest.slice(operator[0].length).trim(); continue; }
    // The end of the next word: the first whitespace or operator outside quotes.
    let i = 0, quote: string | null = null;
    for (; i < rest.length; i++) {
      const c = rest[i]!;
      if (quote) { if (c === quote) quote = null; else if (quote === '"' && c === "\\") i++; continue; }
      if (c === "\\") { i++; continue; }
      if (c === "'" || c === '"') { quote = c; continue; }
      if (/[\s;|&<>()]/u.test(c)) break;
    }
    if (quote) return null;
    const word = oneShellWord(rest.slice(0, i));
    if (word === null) return null;
    words.push(word);
    rest = rest.slice(i).trim();
  }
  return words;
}
/** A conversation option as argparse would take it: --id, --chat, or a prefix of either (--i, --ch), with or without =VALUE. */
const CONVERSATION_OPTION = /^--(i|id|c|ch|cha|chat)(?:=(.*))?$/su;
/**
 * The conversation a read names: `id` when it names it exactly once, with `--id ID` or `--id=ID`; `clear` false when a conversation option
 * appears more than once, in an abbreviated form, or mixed with --chat (stored, never verified). No option at all: id null, clear.
 */
export function readTarget(command: string): { id: string | null; clear: boolean } {
  const words = shellWords(unwrapShell(command));
  if (!words) return { id: null, clear: false };
  const found = words.flatMap((word, i) => {
    const m = CONVERSATION_OPTION.exec(word);
    return m ? [{ name: m[1]!, value: m[2] ?? words[i + 1] ?? null }] : [];
  });
  if (!found.length) return { id: null, clear: true };
  if (found.length === 1 && found[0]!.name === "id") return { id: found[0]!.value || null, clear: true };
  if (found.length === 1 && found[0]!.name === "chat") return { id: null, clear: true };
  return { id: null, clear: false };
}
/** The conversation a read names with `--id ID` (or `--id=ID`), once and unambiguously; null otherwise. */
export function readConversation(command: string): string | null {
  return readTarget(command).id;
}
/** One `wechat.py read`, run by python with its own flags (`python3 -B …`) or directly. */
const PLAIN_READ = /^(?:\S*\/)?(?:python3?(?:\.\d+)?(?:\s+-[A-Za-z]+)*\s+)?\S*wechat\.py\s+read(?:\s|$)/u;
/** Discarding stderr is the one redirection allowed: the read's output is then its stdout alone. */
const STDERR_TO_NULL = /(?:^|\s)2>\s*\/dev\/null(?=\s|$)/gu;
/**
 * Whether the command does anything besides running its words: a pipe, a list (; & && ||), a redirection, a substitution (`…`, $(…), also
 * inside "…"), a comment or a second line, outside single quotes. Arguments in quotes (a group name in Chinese, with spaces) are fine.
 */
function hasShellControl(command: string): boolean {
  let quote: "'" | '"' | null = null, wordStart = true;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") { if (c === "'") quote = null; wordStart = false; continue; }
    if (c === "`" || (c === "$" && command[i + 1] === "(")) return true;
    if (quote === '"') { if (c === "\\") i++; else if (c === '"') quote = null; continue; }
    if (c === "\\") { i++; wordStart = false; continue; }
    if (c === "'" || c === '"') { quote = c; wordStart = false; continue; }
    if (/[|;&<>\r\n]/u.test(c)) return true;
    if (c === "#" && wordStart) return true;
    wordStart = /\s/u.test(c);
  }
  return quote !== null;
}
/**
 * One `wechat.py read` and nothing else (stderr may go to /dev/null). The wrapper is unwrapped first, as Codex records
 * `/bin/zsh -lc 'python3 -B …/wechat.py read --id … --after … --limit 50'`.
 */
export const isPlainReadCommand = (command: string): boolean => {
  const inner = unwrapShell(command).replace(STDERR_TO_NULL, " ").trim();
  return PLAIN_READ.test(inner) && !hasShellControl(inner);
};
/**
 * The whole output is exactly one JSON page with an events list (at the top or under result/data). Codex's aggregatedOutput carries stdout and
 * stderr together, so a read that writes anything to stderr is not one page: such a read is a read, but not verified (`2>/dev/null` keeps it clean).
 * No other line is tolerated, so a second page can never pass as part of the first.
 */
export function isSinglePage(output: string): boolean {
  let page: unknown;
  try { page = JSON.parse(output.trim()); } catch { return false; }
  const x = object(page);
  return !!x && [x.events, object(x.result)?.events, object(x.data)?.events].some(Array.isArray);
}

/** Everything the observer needs from one Turn's items. */
/**
 * `conversationId` is the group's own conversation (message_group.conversation_id): only a read naming it with `--id`, once, is this group's;
 * any other read's messages are left out (wx-cli cursors count per conversation, so another conversation's cursor 80 is not this group's 80).
 * A message is verified only when read by a plain read of exactly this conversation. Without it everything is kept and nothing is verified.
 */
export function recognizeTurn(items: readonly unknown[], recognizers: readonly PlatformRecognizer[], wechat?: WechatCommands, conversationId?: string | null): TurnFacts {
  const commands = items.map(commandOf).filter((record): record is CommandRecord => record !== null);
  const platform: PlatformResult[] = [];
  const incoming = new Map<string, IncomingEvent>();
  let directSends = 0;
  const directSentAt: Array<string | null> = [];
  const read = wechat ? new RegExp(wechat.readCommand, "u") : null, send = wechat ? new RegExp(wechat.sendCommand, "u") : null;
  for (const record of commands) {
    const standard = envelopeResults(record.output);
    platform.push(...(standard.length ? standard : patternResults(record, recognizers)));
    // The first read that showed a message is when it was read.
    // Any read the configured pattern sees counts as a read; only a plain one whose whole output is one page is verified.
    const target = read && (read.test(record.command) || read.test(unwrapShell(record.command))) ? readTarget(record.command) : undefined;
    // With the group's conversation known, only a read of `--id <this conversation>`, named once and plainly, is this group's read: any other
    // (another --id, --chat alone, no option, a repeated or abbreviated one) stores nothing under this group. Without it (an older Turn record),
    // every read is kept and none is verified.
    if (target !== undefined && (!conversationId || (target.clear && target.id === conversationId))) {
      const verified = !!conversationId && target.clear && target.id === conversationId && isPlainReadCommand(record.command) && isSinglePage(record.output);
      for (const event of incomingEvents(record.output)) {
        const seen = incoming.get(event.cursor);
        if (!seen) incoming.set(event.cursor, { ...event, readAt: record.startedAt ?? null, verified });
        // A later plain read of the same message makes it verified; it keeps the first read's time.
        else if (verified && !seen.verified) incoming.set(event.cursor, { ...event, readAt: seen.readAt ?? null, verified });
      }
    }
    if (send?.test(record.command)) { directSends++; if (record.exitCode === 0) directSentAt.push(record.startedAt ?? null); }
  }
  const ordered = [...incoming.values()].sort((a, b) => a.cursor.localeCompare(b.cursor, undefined, { numeric: true }));
  return { itemCount: items.length, commands, platform, incoming: ordered, directSends, directSentAt };
}
