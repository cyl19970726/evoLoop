import { open } from "node:fs/promises";

/** How a command is told on a page: the same way as the other engine's. Handed in, as the two adapters do not know each other. */
export interface CommandText { preview(command: string): { preview: string; commandStart?: string }; redact(text: string): string }

/** What the ledger keeps of a command: without credentials, then cut. The short line is made of the whole command, which may be longer than what is kept. */
export interface KeptCommand { text: string; preview: string; commandStart?: string; cut?: true; /** Asked for while another was still to answer: when it began is not known. */ waited?: true }
/**
 * How a command came out. `background`: Claude Code gave the answer and left it running. `interrupted`: ended from outside, so it neither passed nor
 * failed. `error`: why it was not run, in Claude Code's words.
 */
export interface CommandEnd { state: "completed" | "failed" | "declined" | "interrupted" | "background"; exitCode: number | null; output: string | null; error?: string; cut?: true }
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
/** What is there of an output that is not there as a whole: its beginning, and the last that is known, in whole lines. `more`: that may not be its end. */
interface Parts { first: string; last: string; more?: boolean }
function keptOutput(said: string | Parts, { redact }: CommandText): Pick<CommandEnd, "output" | "cut"> {
  const parts = typeof said === "string" ? null : said, clean = (text: string) => redact(text).replace(/\s+$/, "");
  const first = clean(parts ? parts.first : said as string), last = parts ? clean(parts.last) : first;
  if (!parts && Buffer.byteLength(first) <= OUTPUT_HEAD_BYTES + OUTPUT_TAIL_BYTES) return { output: first || null };
  return { output: [firstOf(first, OUTPUT_HEAD_BYTES), ...(last ? ["…（太长，中间的没有留下）", lastOf(last, OUTPUT_TAIL_BYTES).value, ...(parts?.more ? ["…（太长，后面的可能没有留下）"] : [])] : ["…（太长，后面的没有留下）"])].join("\n"), cut: true };
}
// A line that is there only in part may hold part of a credential, which nothing would know for one.
const fromWholeLine = (text: string) => text.slice((text.indexOf("\n") + 1) || text.length), toWholeLine = (text: string) => text.slice(0, text.lastIndexOf("\n") + 1);
export const liveTail = (output: string) => lastOf(output, LIVE_TAIL_BYTES);

export const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => (part as { text?: unknown } | null)?.text).filter((text): text is string => typeof text === "string").join("\n") : "";

/**
 * What a command that failed said. Claude Code keeps the first 30,000 bytes of it, then cuts the middle out of those, and names no file with the whole;
 * so where there was about that much, what comes last here may not be its end. The missing piece is counted in characters, of one to three bytes: with
 * three it may have been that much, and that is said; with one it surely was, and then the last line is there only in part, and goes. It also goes where
 * it may have been and ends in what may be half a credential.
 */
function ofFailure(said: string): string | Parts {
  const cut = said.length >= 10_000 ? /\n\n\.\.\. \[(\d+) characters truncated\] \.\.\.\n\n/.exec(said) : null;
  const first = cut ? said.slice(0, cut.index) : said, last = cut ? fromWholeLine(said.slice(cut.index + cut[0].length)) : said;
  const kept = Buffer.byteLength(said), gone = cut ? Number(cut[1]) : 0, more = kept + gone * 3 >= 29_000;
  return cut || more ? { first: toWholeLine(first) || first, last: kept + gone >= 29_000 || more && /(?:\bsk-[\w-]*|=(?:"[^"\n]*|'[^'\n]*))$/.test(last) ? toWholeLine(last) : last, more } : said;
}

/**
 * How a command came out, from its result (tried with the pinned Claude Code, 2026-12-29). There is no exit code of its own: a result that is an error
 * begins with `Exit code N`, and one that is none ended with 0, unless Claude Code reads another code as an answer: `grep` that found nothing. That
 * it says in words, without the code, so none is known here. Of an output that is too long it reports the beginning, and where the whole is.
 */
export async function endOf(block: { is_error?: unknown; content?: unknown }, reported: unknown, words: CommandText): Promise<CommandEnd> {
  const text = textOf(block.content);
  if (block.is_error === true) {
    const code = /^Exit code (\d{1,3})(?:\n|$)/.exec(text), refused = /^<tool_use_error>([\s\S]*?)(?:<\/tool_use_error>)?$/.exec(text);
    if (code) return { state: "failed", exitCode: Number(code[1]), ...keptOutput(ofFailure(text.slice(code[0].length)), words) };
    // Without a code it is Claude Code that speaks, not the command: a rule, a hook or Claude Code itself kept it from running. Or it was stopped, by
    // the owner or midway, and what it then tells the model is of no use to a person.
    if (/^(?:The user doesn't want to |\[Request interrupted by user)/.test(text) || (reported as { interrupted?: unknown } | null | undefined)?.interrupted === true) return { state: "interrupted", exitCode: null, output: null };
    return { state: "declined", exitCode: null, output: null, error: firstOf(words.redact(refused?.[1] ?? text), OUTPUT_HEAD_BYTES) };
  }
  const own = reported !== null && typeof reported === "object" ? reported as { stdout?: unknown; stderr?: unknown; interrupted?: unknown; isImage?: unknown; backgroundTaskId?: unknown; returnCodeInterpretation?: unknown; persistedOutputPath?: unknown } : null;
  const told = own?.isImage === true ? "" : own ? [own.stdout, own.stderr].filter(part => typeof part === "string" && part).join("\n") : text;
  const said = typeof own?.persistedOutputPath === "string" && told ? await partsOfFile(own.persistedOutputPath) ?? { first: told, last: toWholeLine(told), more: true } : told;
  if (own?.backgroundTaskId) return { state: "background", exitCode: null, ...keptOutput(said, words) };
  if (own?.interrupted === true) return { state: "interrupted", exitCode: null, ...keptOutput(said, words) };
  return { state: "completed", exitCode: own && !own.returnCodeInterpretation ? 0 : null, ...keptOutput(said, words) };
}

/** How a command that was left running came out, from the notice of its end. All it said is in a file; `before` is what was known when it was left. */
export async function backgroundEnd(notice: { status?: unknown; summary?: unknown; output_file?: unknown }, before: CommandEnd, words: CommandText): Promise<CommandEnd> {
  const code = typeof notice.summary === "string" ? / (?:failed with exit code (\d{1,3})|completed \(exit code (\d{1,3})\))$/.exec(notice.summary) : null;
  const said = typeof notice.output_file === "string" && notice.output_file ? await partsOfFile(notice.output_file) : null;
  const { output, cut } = said !== null ? keptOutput(said, words) : before;
  return { state: notice.status === "completed" ? "completed" : notice.status === "stopped" ? "interrupted" : "failed", exitCode: code ? Number(code[1] ?? code[2]) : null, output, ...(cut ? { cut } : {}) };
}
/** What is in a file Claude Code wrote an output to, or its two ends. The last line may be Claude Code's own. */
async function partsOfFile(path: string): Promise<string | Parts | null> {
  try {
    const file = await open(path, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return null;
      const read = async (length: number, at: number) => { const bytes = Buffer.alloc(length); return bytes.subarray(0, (await file.read(bytes, 0, length, at)).bytesRead).toString("utf8"); };
      const saidOnly = (text: string) => text.replace(/(^|\n)\[exited with code \d{1,3}\]\s*$/, "$1");
      if (stat.size <= FILE_BYTES) return saidOnly(await read(stat.size, 0));
      const first = await read(FILE_BYTES / 2, 0);
      return { first: toWholeLine(first) || first, last: saidOnly(fromWholeLine(await read(FILE_BYTES / 2, stat.size - FILE_BYTES / 2))) };
    } finally { await file.close(); }
  } catch { return null; }
}

/** Whether what comes after this call may begin in another directory: a `cd` holds on, and Claude has tools that change the working tree. */
export const mayMove = (tool: unknown, line = ""): boolean => /\b(?:cd|pushd|popd|chdir)\b/.test(line) || /Worktree$/.test(String(tool));
