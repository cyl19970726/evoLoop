const listItem = /^(\d{1,9}[.)]|[-*+])\s+(\S.*)$/;
const continuation = /^\s{2,}\S/;
// The lookaheads keep the run whole: a line `(.*)$` cannot finish (a lone CR in it) is otherwise retried at every shorter run, 64 KB taking seconds.
const fenceLine = /^\s*(`{3,}(?!`)|~{3,}(?!~))(.*)$/;

export interface AcceptanceLayout {
  items: string[];
  before: string;
  after: string;
}

/** Numbered acceptance items can have unnumbered notes. A plain paragraph is one condition. */
export function acceptanceLayout(text: string): AcceptanceLayout {
  const source = text.trim();
  const empty = { items: [], before: "", after: "" };
  if (!source) return empty;

  type Entry = { condition: string; lines: string[]; ordered: boolean };
  const blocks: (Entry | string)[] = [];
  let entry: Entry | undefined;
  let fence: string | undefined;
  for (const line of source.split(/\r?\n/)) {
    const delimiter = fenceLine.exec(line);
    const mark = delimiter?.[1];
    const item = !fence && !mark ? listItem.exec(line) : null;
    if (item) {
      entry = { condition: item[2]!.trim(), lines: [line], ordered: /^\d/.test(item[1]!) };
      blocks.push(entry);
    } else if (!fence && !mark && entry && continuation.test(line)) {
      const rest = line.trim();
      entry.condition += " " + (listItem.exec(rest)?.[2] ?? rest);
      entry.lines.push(line);
    } else {
      blocks.push(line);
      if (line.trim()) entry = undefined;
      if (mark && !fence) fence = mark;
      else if (mark && fence && mark.startsWith(fence) && !delimiter?.[2]?.trim()) fence = undefined;
    }
  }

  const entries = blocks.filter((block): block is Entry => typeof block !== "string");
  // Preserve a bare Markdown list, including the bullets already used in older records.
  if (entries.length && !blocks.some(block => typeof block === "string" && block.trim()))
    return { ...empty, items: entries.map(item => item.condition) };
  if (!entries.some(item => item.ordered)) return { ...empty, items: [source] };

  const items: string[] = [], before: string[] = [], after: string[] = [];
  for (const block of blocks) {
    if (typeof block !== "string" && block.ordered) items.push(block.condition);
    else (items.length ? after : before).push(...(typeof block === "string" ? [block] : block.lines));
  }
  return { items, before: before.join("\n").trim(), after: after.join("\n").trim() };
}

export function acceptanceConditions(text: string): string[] {
  return acceptanceLayout(text).items;
}

/**
 * A review that found nothing to change: no condition failed and at least one could not be checked yet (another session's
 * verdict, a merge, a missing entrance). The author has nothing to rework; the same Delivery waits to be checked again.
 */
export function onlyUnchecked(results: readonly { result: "passed" | "failed" | "notChecked" }[] | undefined): boolean {
  return !!results?.some(item => item.result === "notChecked") && !results.some(item => item.result === "failed");
}

/**
 * The observation sends nothing back to the author: not used yet, only because something could not be checked. Stated otherwise by
 * `outsideConditions` (the problem is not one of the conditions) or a verdict. A Task pinned to a Flow keeps its Flow's answer: there
 * a missing verdict or check is a step of its own, and a plain step answered notUsed is a return.
 */
export function sendsNothingBack(observation: { result: string; reviewVerdict?: string | undefined;
  conditionReview?: { outsideConditions?: true; results: readonly { result: "passed" | "failed" | "notChecked" }[] } | undefined }, flowName?: string | null): boolean {
  return !flowName && observation.result === "notUsed" && !observation.reviewVerdict &&
    !observation.conditionReview?.outsideConditions && onlyUnchecked(observation.conditionReview?.results);
}
