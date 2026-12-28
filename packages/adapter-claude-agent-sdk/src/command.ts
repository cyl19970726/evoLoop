import { open } from "node:fs/promises";

/** How a command is told on a page: the same way as the other engine's. Handed in, as the two adapters do not know each other. */
export interface CommandText { preview(command: string): { preview: string; commandStart?: string }; redact(text: string): string }

/** What the ledger keeps of a command: without credentials, then cut. The short line is made of the whole command, which may be longer than what is kept. */
export interface KeptCommand { text: string; preview: string; commandStart?: string; cut?: true }
/** How a command came out. `background`: Claude Code gave the answer and left it running. */
export interface CommandEnd { state: "completed" | "failed" | "declined" | "background"; exitCode: number | null; output: string | null; cut?: true }
/** A command of a Turn with what is known of its end, as the ledger reads back. */
export interface LedgerCommand extends KeptCommand { startedAt: string; end: (CommandEnd & { at: string }) | null }

/** Of what a command says, its end tells most; where it began tells what it was. */
const COMMAND_BYTES = 8_000, OUTPUT_HEAD_BYTES = 2_000, OUTPUT_TAIL_BYTES = 6_000, LIVE_TAIL_BYTES = 4_000, FILE_BYTES = 64_000;

/** The end of a text, begun at a whole character. */
function lastOf(text: string, max: number): { value: string; truncated: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return { value: text, truncated: false };
  let start = bytes.length - max;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return { value: bytes.subarray(start).toString("utf8"), truncated: true };
}
const firstOf = (text: string, max: number): string => new TextDecoder("utf-8").decode(Buffer.from(text, "utf8").subarray(0, max), { stream: true }).trimEnd();

export function keptCommand(command: string, words: CommandText): KeptCommand {
  const text = words.redact(command), cut = Buffer.byteLength(text) > COMMAND_BYTES;
  return { text: cut ? `${firstOf(text, COMMAND_BYTES)}\n…（太长，后面的没有留下）` : text, ...words.preview(command), ...(cut ? { cut } : {}) };
}
/** All that was said, or its two ends with something missing between them; `last` is null where the end is not known. */
function keptOutput(said: string | { first: string; last: string | null }, { redact }: CommandText): Pick<CommandEnd, "output" | "cut"> {
  const parts = typeof said === "string" ? null : said, clean = (text: string) => redact(text).replace(/\s+$/, "");
  if (parts?.last === null) return { output: `${firstOf(clean(parts.first), OUTPUT_HEAD_BYTES + OUTPUT_TAIL_BYTES)}\n…（太长，后面的没有留下）`, cut: true };
  const first = clean(parts?.first ?? said as string), last = parts ? clean(parts.last!) : first;
  if (!parts && Buffer.byteLength(first) <= OUTPUT_HEAD_BYTES + OUTPUT_TAIL_BYTES) return { output: first || null };
  return { output: `${firstOf(first, OUTPUT_HEAD_BYTES)}\n…（太长，中间的没有留下）\n${lastOf(last, OUTPUT_TAIL_BYTES).value}`, cut: true };
}
export const liveTail = (output: string) => lastOf(output, LIVE_TAIL_BYTES);

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => (part as { text?: unknown } | null)?.text).filter((text): text is string => typeof text === "string").join("\n") : "";

/**
 * How a command came out, from its result (tried with the pinned Claude Code, 2026-12-29). There is no exit code of its own: a result that is an error
 * begins with `Exit code N`, and one that is none ended with 0, unless Claude Code reads another code as an answer: `grep` that found nothing. That
 * it says in words, without the code, so none is known here. Of an output that is too long it reports the beginning, and where the whole is.
 */
export async function endOf(block: { is_error?: unknown; content?: unknown }, reported: unknown, words: CommandText): Promise<CommandEnd> {
  const text = textOf(block.content);
  if (block.is_error === true) {
    const code = /^Exit code (\d{1,3})(?:\n|$)/.exec(text), refused = /^<tool_use_error>([\s\S]*?)(?:<\/tool_use_error>)?$/.exec(text);
    // Ended from outside, it comes with what Claude Code tells the model about that, and nothing of what the command said.
    return { state: refused ? "declined" : "failed", exitCode: code ? Number(code[1]) : null, ...keptOutput(code ? text.slice(code[0].length) : refused?.[1] ?? "", words) };
  }
  const own = reported !== null && typeof reported === "object" ? reported as { stdout?: unknown; stderr?: unknown; interrupted?: unknown; isImage?: unknown; backgroundTaskId?: unknown; returnCodeInterpretation?: unknown; persistedOutputPath?: unknown } : null;
  const told = own?.isImage === true ? "" : own ? [own.stdout, own.stderr].filter(part => typeof part === "string" && part).join("\n") : text;
  const said = typeof own?.persistedOutputPath === "string" && told ? { first: told, last: (await partsOfFile(own.persistedOutputPath))?.last ?? null } : told;
  if (own?.backgroundTaskId) return { state: "background", exitCode: null, ...keptOutput(said, words) };
  if (own?.interrupted === true) return { state: "failed", exitCode: null, ...keptOutput(said, words) };
  return { state: "completed", exitCode: own && !own.returnCodeInterpretation ? 0 : null, ...keptOutput(said, words) };
}

/** How a command that was left running came out, from the notice of its end. All it said is in a file; `before` is what was known when it was left. */
export async function backgroundEnd(notice: { status?: unknown; summary?: unknown; output_file?: unknown }, before: CommandEnd, words: CommandText): Promise<CommandEnd> {
  const code = typeof notice.summary === "string" ? / (?:failed with exit code (\d{1,3})|completed \(exit code (\d{1,3})\))$/.exec(notice.summary) : null;
  const said = typeof notice.output_file === "string" && notice.output_file ? await partsOfFile(notice.output_file) : null;
  const { output, cut } = said ? keptOutput(said.whole ? said.first : said, words) : before;
  return { state: notice.status === "completed" ? "completed" : "failed", exitCode: code ? Number(code[1] ?? code[2]) : null, output, ...(cut ? { cut } : {}) };
}
/** The two ends of a file Claude Code wrote an output to; the same twice when that is all of it. */
async function partsOfFile(path: string): Promise<{ first: string; last: string; whole: boolean } | null> {
  try {
    const file = await open(path, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return null;
      const read = async (length: number, at: number) => { const bytes = Buffer.alloc(length); return bytes.subarray(0, (await file.read(bytes, 0, length, at)).bytesRead).toString("utf8"); };
      if (stat.size <= FILE_BYTES) { const all = await read(stat.size, 0); return { first: all, last: all, whole: true }; }
      const first = await read(FILE_BYTES / 2, 0), last = await read(FILE_BYTES / 2, stat.size - FILE_BYTES / 2);
      // A line that is there only in part may hold part of a credential, which nothing would know for one.
      return { first: first.slice(0, first.lastIndexOf("\n") + 1) || first, last: last.slice(last.indexOf("\n") + 1), whole: false };
    } finally { await file.close(); }
  } catch { return null; }
}
