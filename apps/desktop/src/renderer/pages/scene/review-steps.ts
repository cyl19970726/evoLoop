/** How one review was gone about (canvas board 158): its steps and words in order, and where each place it named belongs among them. Pure. */
import type { OwnSessionReview, OwnSessionReviewFinding } from "@evoloop/contracts/own-session-review";
import { clockTime, dayOf, type Zone } from "../../../shared/day";
import { stepKind, stepTarget, stepVerbs, type Step } from "../agent/rows";

// To be taken from the contract once the service has it.
/** A review as read, with what is said of its going. */
export type Watched = OwnSessionReview & {
  /** How it went was kept. */
  kept?: boolean;
  /** The step at work. */
  doing?: Step;
};
export type ProcessItem =
  | { kind: "step"; entry: Step }
  | { kind: "said"; id: string; at: string; body: string }
  | { kind: "restarted"; at: string }
  | { kind: "missing"; steps: number };
export type Finding = OwnSessionReviewFinding & { /** The step it belongs to; left out where that cannot be told, and then none is gone to. */ step?: string };
export interface Went {
  review: Watched;
  items: ProcessItem[];
}
export interface Pass {
  id: string; by: { model: string; name: string }; state: OwnSessionReview["state"]; startedAt: string; endedAt: string | null; found: number; round: number;
  /** How it went was kept. */
  kept: boolean;
}

export type Block =
  | { type: "said"; key: string; body: string }
  | { type: "group"; key: string; steps: Step[] }
  | { type: "finding"; key: string; finding: Finding; group: string }
  | { type: "line"; key: string; words: string };

/** Steps between two things said are one group; a place stands under the group it was tried or read in. */
export function blocksOf(items: readonly ProcessItem[], findings: readonly Finding[], zone: Zone): Block[] {
  const blocks: Block[] = [];
  let group: Step[] | null = null;
  const close = () => {
    if (!group) return;
    const steps = group, key = `steps:${steps[0]!.id}`;
    group = null;
    blocks.push({ type: "group", key, steps });
    for (const finding of findings) if (finding.step && steps.some(step => step.id === finding.step)) blocks.push({ type: "finding", key: `finding:${finding.id}`, finding, group: key });
  };
  items.forEach((item, at) => {
    if (item.kind === "step") { (group ??= []).push(item.entry); return; }
    close();
    if (item.kind === "said") blocks.push({ type: "said", key: item.id, body: item.body });
    else if (item.kind === "restarted") blocks.push({ type: "line", key: `restarted:${at}`, words: `${clockTime(item.at, zone)} 服务重启，从头再审` });
    else blocks.push({ type: "line", key: `missing:${at}`, words: `这里有 ${item.steps} 步没存下来` });
  });
  close();
  return blocks;
}

/** 正在运行 npm test: the step at work, null where none is. */
export function doing(step: Step | null | undefined): string | null {
  if (!step || step.state !== "running") return null;
  const kind = stepKind(step);
  return `正在${kind === "edit" ? "在副本里改" : stepVerbs[kind]} ${stepTarget(step)}`.trimEnd();
}

/** The step a review that was broken off stands at: its result never came. */
export function stoppedAt(items: readonly ProcessItem[], state: OwnSessionReview["state"]): string | null {
  if (state !== "stopped" && state !== "failed") return null;
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!;
    // Before a restart is another try, which was begun again.
    if (item.kind === "restarted") return null;
    if (item.kind === "step" && (item.entry.state === "interrupted" || item.entry.state === "unknown")) return item.entry.id;
  }
  return null;
}

/** What one pass came to, as its line in the list says it. */
export const passSaid = (pass: Pass): string =>
  pass.state === "done" ? pass.found ? `挑出 ${pass.found} 处` : "没挑出毛病" : pass.state === "failed" ? "没审成" : pass.state === "stopped" ? "停了，没审完" : "在审";

/**
 * The passes, the latest first. A line goes between one that was asked for anew (the first of its row) and what came before, with the day of what
 * came before, or on the same day its time.
 */
export function passLines(passes: readonly Pass[], zone: Zone): ({ pass: Pass } | { line: string })[] {
  const out: ({ pass: Pass } | { line: string })[] = [];
  for (let at = passes.length - 1; at >= 0; at--) {
    const pass = passes[at]!, before = passes[at - 1];
    out.push({ pass });
    if (pass.round !== 1 || !before) continue;
    const then = before.endedAt ?? before.startedAt;
    out.push({ line: !zone ? "" : dayOf(then, zone) === dayOf(pass.startedAt, zone) ? clockTime(then, zone) : dayOf(then, zone).slice(5) });
  }
  return out;
}
