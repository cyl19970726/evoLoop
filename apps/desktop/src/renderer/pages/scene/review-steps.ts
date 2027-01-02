/** How one review was gone about (canvas board 158): its steps and words in order, and where each place it named belongs among them. Pure. */
import type { OwnSessionReviewFinding, OwnSessionReviewRound, OwnSessionReviewState, OwnSessionReviewStep } from "@evoloop/contracts/own-session-review";
import { clockTime, dayOf, type Zone } from "../../../shared/day";
import { stepKind, stepTarget, stepVerbs, type Step } from "../agent/rows";

/** What has been read of one review's steps. */
export interface Gathered { state: OwnSessionReviewState; kept: boolean; steps: readonly OwnSessionReviewStep[] }

/** Each that is new or not the same any more takes the place of the one with its number. */
export function merged(before: readonly OwnSessionReviewStep[], next: readonly OwnSessionReviewStep[]): readonly OwnSessionReviewStep[] {
  if (!next.length) return before;
  const by = new Map(before.map(one => [one.n, one]));
  for (const one of next) by.set(one.n, one);
  return [...by.values()].sort((a, b) => a.n - b.n);
}

/** What is drawn as a step, as against what it said and what the service says between them. */
export const stepIn = (item: OwnSessionReviewStep): Step | null =>
  item.kind === "entry" && (item.entry.kind === "tool" || item.entry.kind === "reasoning" && item.entry.readable && item.entry.body.trim() !== "") ? item.entry : null;

export type Block =
  | { type: "said"; key: string; body: string }
  | { type: "group"; key: string; steps: Step[]; /** Their numbers in the review. */ numbers: number[] }
  | { type: "finding"; key: string; finding: OwnSessionReviewFinding; group: string }
  | { type: "line"; key: string; words: string };

/** Steps between two things said are one group; a place stands under the group it was tried or read in. */
export function blocksOf(items: readonly OwnSessionReviewStep[], findings: readonly OwnSessionReviewFinding[], zone: Zone): Block[] {
  const blocks: Block[] = [];
  let group: { steps: Step[]; numbers: number[] } | null = null;
  const close = () => {
    if (!group) return;
    const { steps, numbers } = group, key = `steps:${steps[0]!.id}`;
    group = null;
    blocks.push({ type: "group", key, steps, numbers });
    for (const finding of findings) if (typeof finding.step === "number" && numbers.includes(finding.step)) blocks.push({ type: "finding", key: `finding:${finding.id}`, finding, group: key });
  };
  for (const item of items) {
    const step = stepIn(item);
    if (step) { group ??= { steps: [], numbers: [] }; group.steps.push(step); group.numbers.push(item.n); continue; }
    // A record of the engine's own is not one of its steps, and does not part them.
    if (item.kind === "entry" && item.entry.kind !== "message") continue;
    close();
    if (item.kind === "entry") blocks.push({ type: "said", key: item.entry.id, body: (item.entry as { body: string }).body });
    else if (item.kind === "again") blocks.push({ type: "line", key: `again:${item.n}`, words: `${clockTime(item.at, zone)} 服务重启，从头再审` });
    else blocks.push({ type: "line", key: `missing:${item.n}`, words: `这里有 ${item.count} 步没存下来` });
  }
  close();
  return blocks;
}

/** 正在运行 npm test: the step at work, null where none is. */
export function doing(items: readonly OwnSessionReviewStep[]): string | null {
  for (let at = items.length - 1; at >= 0; at--) {
    const step = stepIn(items[at]!);
    if (!step || step.state !== "running") continue;
    const kind = stepKind(step);
    return `${kind === "edit" ? "正在副本里改" : `正在${stepVerbs[kind]}`} ${stepTarget(step)}`.trimEnd();
  }
  return null;
}

/** The step a review that was broken off stands at: the last one, where its result never came. */
export function stoppedAt(items: readonly OwnSessionReviewStep[], state: OwnSessionReviewState): string | null {
  if (state !== "stopped" && state !== "failed") return null;
  for (let at = items.length - 1; at >= 0; at--) {
    const step = stepIn(items[at]!);
    if (step) return step.state === "interrupted" || step.state === "unknown" ? step.id : null;
  }
  return null;
}

/** What one pass came to, as its line in the list says it. */
export const passSaid = (pass: OwnSessionReviewRound): string =>
  pass.state === "done" ? pass.found ? `挑出 ${pass.found} 处` : "没挑出毛病" : pass.state === "failed" ? "没审成" : pass.state === "stopped" ? "停了，没审完" : "在审";

/**
 * The passes, the latest first. A line goes between one that was asked for anew (the first of its row) and what came before, with the day of what
 * came before, or on the same day its time.
 */
export function passLines(passes: readonly OwnSessionReviewRound[], zone: Zone): ({ pass: OwnSessionReviewRound } | { line: string })[] {
  const out: ({ pass: OwnSessionReviewRound } | { line: string })[] = [];
  for (let at = passes.length - 1; at >= 0; at--) {
    const pass = passes[at]!, before = passes[at - 1];
    out.push({ pass });
    if (pass.round !== 1 || !before) continue;
    const then = before.endedAt ?? before.startedAt;
    out.push({ line: !zone ? "" : dayOf(then, zone) === dayOf(pass.startedAt, zone) ? clockTime(then, zone) : dayOf(then, zone).slice(5) });
  }
  return out;
}
