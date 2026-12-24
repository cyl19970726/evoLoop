/**
 * The acceptance table a Task's body carries between two markers. The service writes it; the service and the page take it out by this one rule.
 * Only the generated block counts: an opening marker followed by its heading, closed with no second opening marker in between, and not inside a
 * code block. Anything else is the author's own text.
 */
export const BLOCK_START = "[//]: # (evoloop:acceptance)";
export const BLOCK_END = "[//]: # (/evoloop:acceptance)";
export const BLOCK_HEADING = "## 怎样算完成";

// Linear in the body: a body is up to 64 KB, and the server and the task page run this on it.

/** Each line as a marker could be read from it: null inside a fenced or indented code block. A fence that is never closed hides nothing. */
function markable(lines: readonly string[]): Array<string | null> {
  const read = lines.map(line => /^ {0,3}(?! )/.test(line) && !line.startsWith("\t") ? line.trim() : null);
  // A line that could close a fence: one mark repeated and nothing else.
  const runs = lines.map(line => /^\s*(`+|~+)\s*$/.exec(line)?.[1] ?? "");
  // Read upwards first, so an opening with no long enough run below it is never searched for.
  const opens: string[] = [], longest: Record<string, number> = {};
  for (let i = lines.length - 1; i >= 0; i--) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]!)?.[1], run = runs[i]!;
    if (fence && longest[fence[0]!]! >= fence.length) opens[i] = fence;
    if (run && !(longest[run[0]!]! >= run.length)) longest[run[0]!] = run.length;
  }
  for (let i = 0; i < lines.length; i++) {
    const fence = opens[i];
    if (!fence) continue;
    let end = i + 1;
    while (!runs[end]!.startsWith(fence)) end++;
    read.fill(null, i, end + 1);
    i = end;
  }
  return read;
}

export function stripAcceptanceBlock(content: string): string {
  const lines = content.split("\n"), read = markable(lines), kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (read[i] === BLOCK_START) {
      // Both searches stop at the next marker at the latest, so no line is looked at twice over.
      let next = i + 1;
      while (next < lines.length && !lines[next]!.trim()) next++;
      if (lines[next]?.trim() === BLOCK_HEADING) {
        while (next < lines.length && read[next] !== BLOCK_END && read[next] !== BLOCK_START) next++;
        if (read[next] === BLOCK_END) { i = next; continue; }
      }
    }
    kept.push(lines[i]!);
  }
  return kept.join("\n").trimEnd();
}
