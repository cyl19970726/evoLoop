/** A file's patch as rows with line numbers, and keeping the place a person was looking at when the rows change under them. */
import type { TurnDiffFile } from "@evoloop/contracts/turn-diffs";

export type LineKind = "add" | "del" | "same" | "hunk" | "meta";
export interface DiffLine { kind: LineKind; text: string; old: number | null; now: number | null }

const header = /^(?:diff --git |index |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename (?:from|to) |copy (?:from|to) |--- |\+\+\+ )/;

export function diffLines(file: Pick<TurnDiffFile, "patch" | "change">): { lines: DiffLine[]; binary: boolean } {
  if (file.patch === null) return { lines: [], binary: false };
  const all = file.patch.replace(/\n$/, "").split("\n"), first = all.findIndex(line => line.startsWith("@@"));
  if (first < 0) {
    if (all.some(line => line.startsWith("Binary files ") || line.startsWith("GIT binary patch"))) return { lines: [], binary: true };
    // Without hunk headers an added or deleted file may come as its bare content.
    if (file.change !== "add" && file.change !== "delete") return { lines: [], binary: false };
    let from = 0;
    while (from < all.length && header.test(all[from]!)) from += 1;
    const sign = file.change === "add" ? "+" : "-", content = all.slice(from), signed = content.every(line => line.startsWith(sign));
    return { binary: false, lines: (content.length === 1 && content[0] === "" ? [] : content).map((text, at) => ({
      kind: file.change === "add" ? "add" : "del", text: signed ? text.slice(1) : text,
      old: file.change === "delete" ? at + 1 : null, now: file.change === "add" ? at + 1 : null,
    })) };
  }
  let old = 0, now = 0;
  // Only what comes before the first hunk is a header: a removed line that reads "-- x" looks like one and is not.
  return { binary: false, lines: all.slice(first).map((line): DiffLine => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) { old = Number(hunk[1]); now = Number(hunk[2]); return { kind: "hunk", text: line, old: null, now: null }; }
    const text = line.slice(1);
    if (line.startsWith("+")) return { kind: "add", text, old: null, now: now++ };
    if (line.startsWith("-")) return { kind: "del", text, old: old++, now: null };
    if (line.startsWith("\\")) return { kind: "meta", text: line, old: null, now: null };
    return { kind: "same", text, old: old++, now: now++ };
  }) };
}

/** What a row is, whatever its line number has become: `group` is its file. */
export interface Placed { group: string; kind: string; text: string; number: number | null }
/**
 * Where the row that was at the top has gone: the same words of the same file, nearest to the number it had; then its file; then the same place in
 * the list.
 */
export function findPlace(before: Placed, rows: readonly Placed[], at: number): number {
  let best = -1, far = Infinity, file = -1;
  for (const [index, row] of rows.entries()) {
    if (row.group !== before.group) continue;
    if (file < 0) file = index;
    if (row.kind !== before.kind || row.text !== before.text) continue;
    const distance = Math.abs((row.number ?? 0) - (before.number ?? 0));
    if (distance < far) { best = index; far = distance; }
  }
  return best >= 0 ? best : file >= 0 ? file : Math.min(at, Math.max(0, rows.length - 1));
}

/** How many columns of a fixed-width font the words take: wide characters two, a tab four. */
export const columns = (text: string): number =>
  text.length + (text.match(/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/g)?.length ?? 0) + 3 * (text.match(/\t/g)?.length ?? 0);
