import { resolve } from "node:path";
import { patchesIn } from "./command-text.js";

/** What `apply_patch` prints once every file of its patch is changed; under it stands a row for each. One that stops half-way leaves the files before changed, and does not print it. */
const done = "Success. Updated the following files:";
/** What a shell prints of a `cd` that did not go: `zsh:cd:1: no such file or directory: web`, `bash: line 1: cd: web: No such file or directory`. */
const stayed = /^[^\n]{0,200}?\bcd:/m;
/** With more, or with a piece taken out, that a patch is not in the output says nothing. */
const LONGEST = 200_000, cut = /…\s?\d+ \w+ truncated\s?…/;

/** One file of a patch, as the engine tells a change it made itself. `path` is a full one, and empty where it is not known in which directory the patch ran. */
export interface PatchedFile { path: string; kind: { type: "add" | "delete" | "update"; move_path: string | null }; diff: string }
/** The changes that went in. `trouble`: `failed`, the patch did not go in and changed nothing; `incomplete`, one of several files or patches did not, and the others may have. */
export interface CommandPatches { changes: PatchedFile[]; trouble: "failed" | "incomplete" | null }

interface Hunk { type: PatchedFile["kind"]["type"]; name: string; moved: string | null; body: string[] }
function hunksOf(text: string): Hunk[] {
  const all: Hunk[] = [];
  for (const row of text.split(/\r?\n/)) {
    const [, type, name] = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(row) ?? [], last = all.at(-1);
    if (type) all.push({ type: type.toLowerCase() as Hunk["type"], name: name!.trim(), moved: null, body: [] });
    else if (row.startsWith("*** Move to: ") && last) last.moved = row.slice(13).trim();
    else if (last && !row.startsWith("*** ")) last.body.push(row);
  }
  return all;
}
/** The rows `apply_patch` prints of a patch that went in: the names as they stand in it, that of a moved file the new one. */
const rowsOf = (hunks: readonly Hunk[]): string[] => hunks.map(({ type, name, moved }) => `${type === "add" ? "A" : type === "delete" ? "D" : "M"} ${moved ?? name}`);
function reports(output: string): string[][] {
  const all: string[][] = [];
  let open: string[] | null = null;
  for (const row of output.split(/\r?\n/)) if (row.endsWith(done)) all.push(open = []); else if (open && /^[AMD] \S/.test(row)) open.push(row); else open = null;
  return all;
}

/** A change with the lines it takes out and puts in marked, whatever its kind. */
const marked = ({ kind, diff }: PatchedFile): string => kind.type !== "add" ? diff : diff && `@@\n${diff.replace(/\n$/, "").split("\n").map(row => `+${row}`).join("\n")}`;
/** One change for each file: a patch may name a file twice (taken away and written anew), and so may two patches. Where the names are not sure they stay apart. */
function eachOnce(changes: readonly PatchedFile[]): PatchedFile[] {
  const all: PatchedFile[] = [];
  for (const change of changes) {
    const n = change.path ? all.findIndex(({ path, kind }) => (kind.move_path ?? path) === change.path) : -1, before = all[n];
    if (!before) { all.push(change); continue; }
    const to = change.kind.move_path ?? change.path, gone = change.kind.type === "delete";
    all[n] = { path: before.path, kind: { type: gone ? "delete" : "update", move_path: gone || to === before.path ? null : to }, diff: gone ? "" : [marked(before), marked(change)].filter(Boolean).join("\n") };
  }
  return all;
}

/**
 * What the patches in a command that is over changed. The engine tells a patch as a change only when it is all there is to a command; with another command
 * on the line it tells the command and nothing else, and its exit code may be that of the other one. So a patch counts as gone in only when its files stand under its
 * own report in the output. Null when the line holds no patch.
 */
export function patchesOf(command: string, output: string | null, cwd: string): CommandPatches | null {
  const patches = patchesIn(command).map(patch => ({ ...patch, hunks: hunksOf(patch.text) })).filter(({ hunks }) => hunks.length);
  if (!patches.length) return null;
  const left = reports(output ?? ""), changes: PatchedFile[] = [];
  let lost = 0, several = patches.length > 1;
  for (const { hunks, dir } of patches) {
    const rows = rowsOf(hunks), at = left.findIndex(report => report.length === rows.length && rows.every(row => report.includes(row)));
    if (at < 0) { lost++; several ||= hunks.length > 1; continue; }
    left.splice(at, 1);
    const full = (name: string): string => dir === null || dir && stayed.test(output!) ? "" : resolve(cwd, dir, name);
    for (const { type, name, moved, body } of hunks) {
      const text = body.map(row => type === "add" ? row.slice(1) : row).join("\n");
      // The first piece of an update may stand without its mark.
      changes.push({ path: full(name), kind: { type, move_path: moved && full(moved) }, diff: type === "update" && text && !text.startsWith("@@") ? `@@\n${text}` : text });
    }
  }
  const heard = !!output?.trim() && output.length <= LONGEST && !cut.test(output) && patches.every(({ told }) => told);
  return { changes: eachOnce(changes), trouble: !lost || !heard ? null : several ? "incomplete" : "failed" };
}
