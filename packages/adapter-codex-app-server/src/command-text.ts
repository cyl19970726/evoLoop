import { posix } from "node:path";

/** Longer or deeper than anybody writes: such a line is not read. */
const LIMITS = { chars: 200_000, depth: 20 };
/** With one of these in front of a command, taking commands out would make another line of it. */
const reserved = /^(?:if|then|elif|else|fi|for|while|until|select|do|done|case|esac|function|time|coproc|[{}!]|\[\[)(?:\s|$)/;
/** What only prepares the command after it, or ends the line when that cannot be done. */
const quiet = /^(?:cd|pushd|popd|set|exit|return|true|:)(?:\s|$)/;
/** With no words of its own, at most where its output goes. */
const alone = /^(?:\S*\/)?apply_?patch(?:\s+(?:\d*|&)>{1,2}(?:&\d|\s*[^\s&|;>][^\s&|;]*))*$/;

/** One command of a line, without the texts it is given, and what joins it to the next. */
interface Part { text: string; joint: string; given: string[]; /** The shell fills in what stands in a text it is given: nothing quotes the word that ends it. */ filled?: boolean }
/** The line is not surely read. */
class Unsure extends Error {}

/** The words behind `zsh -lc`, or the command as it is. They may be quoted in several pieces. */
export function inner(command: string): string {
  const all = command.trim(), shell = /^(?:\/[\w./-]+\/)?(?:bash|zsh|sh|dash|ksh|fish)\s+-[a-z]*c[a-z]*\s+(?=['"])/.exec(all)?.[0], text = shell && all.slice(shell.length);
  if (!text || !/^(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\;&|<>()])+$/.test(text)) return all;
  return text.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, single?: string, double?: string, one?: string) =>
    single ?? double?.replace(/\\(["\\$`\n])/g, (_all, c: string) => c === "\n" ? "" : c) ?? (one === "\n" ? "" : one!)).trim();
}

/** Reads just enough of the shell to see where a command and a text given with `<<` end. Without the texts, the line is what it was. */
class Reader {
  /** A text given with `<<` was seen. */
  found = false;
  /** The commands that stood in brackets, wherever: `$(…)` in a quoted text too. */
  readonly inside: string[] = [];
  /** One stood between backticks, and nobody looked into it. */
  unread = false;
  private at = 0;
  constructor(private readonly line: string) {}

  /** The commands up to the end of the line, or up to the bracket that closes this one. */
  parts(depth = 0): Part[] {
    const { line } = this, all: Part[] = [], waiting: Array<{ end: string; tabs: boolean; plain: boolean; part: Part }> = [];
    if (depth > LIMITS.depth) throw new Unsure();
    let part: Part = { text: "", joint: "", given: [] };
    const close = (joint: string) => { part.text = part.text.trim(); part.joint = joint; if (part.text) all.push(part); part = { text: "", joint: "", given: [] }; };
    const take = (length: number) => { part.text += line.slice(this.at, this.at + length); this.at += length; };
    while (this.at < line.length) {
      const c = line[this.at]!, next = line[this.at + 1], rest = () => line.slice(this.at, this.at + 200);
      if (c === "\\") take(2);
      else if (c === "'" || c === "`" || c === "$" && next === "'") {
        take(this.quoted());
      }
      else if (c === '"') this.double(part, depth);
      else if ((c === "$" || c === "(") && line.startsWith("((", this.at + (c === "$" ? 1 : 0))) throw new Unsure();
      else if ((c === "$" || c === "<" || c === ">") && next === "(") this.nested(part, depth, 2);
      else if (c === "(") { if (part.text.endsWith("=")) throw new Unsure(); this.nested(part, depth, 1); }
      else if (c === ")") { if (!depth) throw new Unsure(); break; }
      else if (c === "#" && /[\s;&|()]/.test(line[this.at - 1] ?? " ") && line[this.at - 2] !== "\\") { while (this.at < line.length && line[this.at] !== "\n") this.at++; }
      else if (line.startsWith("<<<", this.at)) take(3);
      else if (c === "<" && next === "<") {
        const mark = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+)/.exec(rest());
        if (!mark) throw new Unsure();
        // `3<<END`: which of its files the text is.
        let digits = this.at; while (/\d/.test(line[digits - 1] ?? "")) digits--;
        if (digits < this.at && /\s/.test(line[digits - 1] ?? " ")) part.text = part.text.slice(0, digits - this.at);
        const end = mark[2]!.replace(/['"\\]/g, "");
        waiting.push({ tabs: mark[1] === "-", end, plain: end === mark[2], part }); this.at += mark[0].length; this.found = true;
      }
      else if (c === "\n") { this.at++; for (const { end, tabs, plain, part: to } of waiting.splice(0)) { to.given.push(this.given(end, tabs, plain)); to.filled ||= plain; } close("\n"); }
      else if (c === ">" && (next === "&" || next === "|") || c === "<" && next === "&" || c === "&" && next === ">") take(2);
      else if (c === ";" || c === "&" || c === "|") {
        const joint = /^(?:&&|\|\||\|&|;;|[;&|])/.exec(rest())![0];
        if (joint === ";;") throw new Unsure();
        this.at += joint.length; close(joint);
      }
      else take(1);
    }
    if (waiting.length || depth && this.at >= line.length) throw new Unsure();
    close("");
    return all;
  }
  /** How long the quote is that opens here. A command between backticks is not looked into, so it must have no text of its own. */
  private quoted(): number {
    const { line, at } = this, from = line[at] === "$" ? at + 1 : at, quote = line[from]!, escapes = quote === "`" || from > at;
    this.unread ||= quote === "`";
    for (let i = from + 1; i < line.length; i++) if (line[i] === "\\" && escapes) i++; else if (line[i] === quote) {
      if (quote === "`" && line.slice(from, i).includes("<<")) break;
      return i + 1 - at;
    }
    throw new Unsure();
  }
  private double(part: Part, depth: number): void {
    const { line } = this;
    part.text += '"'; this.at++;
    while (this.at < line.length) {
      const c = line[this.at]!;
      if (c === "$" && line[this.at + 1] === "(") { this.nested(part, depth, 2); continue; }
      const length = c === "\\" ? 2 : c === "`" ? this.quoted() : 1;
      part.text += line.slice(this.at, this.at + length); this.at += length;
      if (c === '"') return;
    }
    throw new Unsure();
  }
  /** What stands in brackets. `$(cat <<END …)` is only a way to write a long text down. */
  private nested(part: Part, depth: number, opening: number): void {
    const { line } = this, open = line.slice(this.at, this.at + opening);
    if (line.startsWith("((", this.at + opening - 1)) throw new Unsure();
    this.at += opening;
    const all = this.parts(depth + 1), only = all.length === 1 ? all[0]! : null;
    for (const { text } of all) this.inside.push(text);
    this.at++;
    part.text += open === "$(" && only?.text === "cat" && only.given.length ? "…" : `${open}${told(all)})`;
  }
  /** The text that starts here, and past the row that ends it. In one that is `plain`, a row may go on in the next. */
  private given(end: string, tabs: boolean, plain: boolean): string {
    const { line } = this, from = this.at; let on = false;
    for (;;) {
      if (this.at >= line.length) throw new Unsure();
      const start = this.at, stop = line.indexOf("\n", start), row = line.slice(start, stop < 0 ? undefined : stop);
      this.at = stop < 0 ? line.length : stop + 1;
      if (!on && (tabs ? row.replace(/^\t+/, "") : row) === end) return line.slice(from, start);
      on = plain && /(?:^|[^\\])(?:\\\\)*\\$/.test(row);
    }
  }
}
/** The commands in one row again. After a word of the shell itself a new line is no more than a space. */
const told = (all: Part[]): string => all.map(({ text, joint }, n) => {
  const last = n === all.length - 1, plain = joint === "\n" && (reserved.test(text) || reserved.test(all[n + 1]?.text ?? ""));
  return text + (last ? joint === "&" ? " &" : "" : plain ? " " : joint === "\n" || joint === ";" ? "; " : ` ${joint} `);
}).join("");

/** Every command of a line by itself, those in brackets too, without comments and without the texts given with `<<`. Null when the line is not surely read, or has one between backticks. */
export function commandsOf(command: string): string[] | null {
  if (command.length > LIMITS.chars) return null;
  try {
    const reader = new Reader(inner(command)), all = [...reader.parts().map(part => part.text), ...reader.inside];
    return reader.unread ? null : all;
  } catch (error) { if (error instanceof Unsure) return null; throw error; }
}

/** The files a patch changes, or null when the command is not just a patch: what comes after `|` or `||` is not simply the next command. */
function patched(part: Part, before: string): string[] | null {
  const [text] = part.given;
  if (!text || part.given.length > 1 || !alone.test(part.text) || !/^\s*\*\*\* Begin Patch\s*$/.test(text.split("\n", 1)[0]!) || before.startsWith("|") || part.joint.startsWith("|")) return null;
  // What a patch puts into a file starts with a sign or a space.
  return [...text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(([, name]) => name!.trim());
}

/** A patch on a line. `dir`: where the line had gone before it, from where it began; null when that is not sure. `told`: what it prints is not sent elsewhere, and names its files as the patch does. */
export interface PatchGiven { text: string; dir: string | null; told: boolean }
const goes = /^(?:cd|pushd|popd)(?:\s|$)/, plainly = /^cd\s+(?:'([^']+)'|"([^"$`\\]+)"|([^\s'"$`\\*?~<>(){}[\]-][^\s'"$`\\*?<>(){}[\]]*))$/;
/** The patches of a line, in their order. None when the line is not surely read. */
export function patchesIn(command: string): PatchGiven[] {
  if (command.length > LIMITS.chars || !command.includes("<<")) return [];
  try {
    const all = new Reader(inner(command)).parts(), found: PatchGiven[] = [];
    if (all.some(part => reserved.test(part.text))) return [];
    // `loose`: a `cd` that only ran if what stands before it went well.
    let dir: string | null = "", loose = false;
    for (const [n, part] of all.entries()) {
      const before = all[n - 1]?.joint ?? "";
      if (loose && before !== "&&") { dir = null; loose = false; }
      const names = patched(part, before);
      if (names) found.push({ text: part.given[0]!, dir, told: !part.text.replace(/2>&1/g, "").includes(">") && !(part.filled && names.some(name => /[$`\\]/.test(name))) });
      // In a pipe or in the background it only moves itself.
      if (!goes.test(part.text) || before === "|" || before === "|&" || ["|", "|&", "&"].includes(part.joint)) continue;
      const to = plainly.exec(part.text), name = to && (to[1] ?? to[2] ?? to[3])!;
      loose ||= before === "&&";
      dir = !name || before === "||" ? null : posix.isAbsolute(name) ? name : dir === null ? null : posix.join(dir, name);
    }
    return found;
  } catch (error) { if (error instanceof Unsure) return []; throw error; }
}

/**
 * What a command line says without the texts given to its commands with `<<`: those are no commands, and hide the ones after them. A patch is told by
 * the files it changes when it is all there is, and otherwise left out: it is over in no time, and what runs is the rest. Null when there is no such
 * text, or the line is not surely read. For display only.
 */
export function withoutTexts(command: string, nameOf: (path: string) => string | null): string | null {
  if (command.length > LIMITS.chars || !command.includes("<<")) return null;
  try {
    const reader = new Reader(inner(command)), all = reader.parts();
    if (!reader.found) return null;
    if (all.some(part => reserved.test(part.text))) return told(all);
    const files = all.map((part, n) => patched(part, all[n - 1]?.joint ?? "")), last = files.findLastIndex(names => names !== null);
    if (last < 0) return told(all);
    const rest: Part[] = [];
    for (const [n, part] of all.entries()) {
      if (files[n] !== null || n < last && quiet.test(part.text)) continue;
      const one = rest.at(-1);
      if (one && one.joint !== "&") one.joint = all[n - 1]!.joint;
      rest.push(part);
    }
    if (rest.some(part => !quiet.test(part.text))) return told(rest);
    const changed = [...new Set(files.flatMap(names => names ?? []))], first = changed.map(nameOf).find(name => name !== null);
    return `apply_patch${first ? ` ${first}${changed.length > 1 ? ` 等 ${changed.length} 个` : ""}` : ""}`;
  } catch (error) { if (error instanceof Unsure) return null; throw error; }
}
