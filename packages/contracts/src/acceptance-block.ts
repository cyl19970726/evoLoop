/**
 * The acceptance table a Task's body carries between two markers. The service writes it; the service and the page take it out by this one rule.
 * Only the generated block counts: an opening marker followed by its heading, closed with no second opening marker in between, and not inside a
 * code block. Anything else is the author's own text.
 */
export const BLOCK_START = "[//]: # (evoloop:acceptance)";
export const BLOCK_END = "[//]: # (/evoloop:acceptance)";
export const BLOCK_HEADING = "## 怎样算完成";

/** Each line as a marker could be read from it: null inside a fenced or indented code block. A fence that is never closed hides nothing. */
function markable(lines: readonly string[]): Array<string | null> {
  const read = lines.map(line => /^ {0,3}(?! )/.test(line) && !line.startsWith("\t") ? line.trim() : null);
  for (let i = 0; i < lines.length; i++) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]!)?.[1];
    if (!fence) continue;
    const end = lines.findIndex((line, j) => j > i && line.trim().startsWith(fence) && [...line.trim()].every(char => char === fence[0]));
    if (end < 0) continue;
    read.fill(null, i, end + 1);
    i = end;
  }
  return read;
}

export function stripAcceptanceBlock(content: string): string {
  const lines = content.split("\n"), read = markable(lines), kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (read[i] === BLOCK_START && lines.slice(i + 1).find(line => line.trim())?.trim() === BLOCK_HEADING) {
      const next = read.findIndex((line, j) => j > i && (line === BLOCK_END || line === BLOCK_START));
      if (next >= 0 && read[next] === BLOCK_END) { i = next; continue; }
    }
    kept.push(lines[i]!);
  }
  return kept.join("\n").trimEnd();
}
