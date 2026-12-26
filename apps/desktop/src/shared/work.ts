/**
 * Where the pull request of an own Session stands, as its 任务 tab draws it (canvas boards 77 and 78): the words at the top right and the four
 * marks under them. The step is the service's alone to say; this only writes it out.
 */
import type { OwnSessionWork, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";

/** null: not come to yet. */
export type StepMark = "done" | "now" | "red" | "yours" | null;
export type StepTone = "working" | "yours" | "done" | "idle";
export interface WorkShown { words: string; tone: StepTone; marks: StepMark[] }

export const stepNames = ["做", "试", "上线", "真用过"] as const;

const shown = (words: string, tone: StepTone, ...marks: StepMark[]): WorkShown => ({ words, tone, marks: stepNames.map((_, at) => marks[at] ?? null) });

/**
 * `who` tries it, where that is known; `versions` is how often it has been handed in, null before the Task is read. Returns null for a step of a
 * newer service, which is not guessed at.
 */
export function workShown(work: Pick<OwnSessionWork, "step" | "failures">, who: string | null, versions: number | null): WorkShown | null {
  const steps: Record<OwnSessionWorkStep, () => WorkShown> = {
    not_registered: () => shown("还没登记成任务", "idle", "done"),
    checks_running: () => shown("在跑检查", "working", "now"),
    checks_failed: () => shown("检查没过，它在改", "working", "red"),
    conflict: () => shown("和主线冲突，它在改", "working", "red"),
    trying: () => shown((versions ?? 0) > 1 ? "在试新的一版" : `${who ?? ""}在试`, "working", "done", "now"),
    fixing: () => shown(work.failures ? `在改，第 ${work.failures} 次` : "在改", "working", "done", "red"),
    // The Leader has it also when nothing was ever handed in, the checks going on failing: then it is the making that did not come off.
    leader: () => work.failures || versions ? shown("组长在看", "working", "done", "red") : versions === null ? shown("组长在看", "working") : shown("组长在看", "working", "red"),
    to_merge: () => shown("试过了，等合并", "working", "done", "done", "now"),
    asks_owner: () => shown("等你一句", "yours", "done", "done", "yours"),
    to_install: () => shown("合了，等装上", "working", "done", "done", "now"),
    owner_only: () => shown("装上了，只有你看得到", "done", "done", "done", "done"),
    to_use: () => shown(`${who ?? ""}在再看一遍`, "working", "done", "done", "done", "now"),
    used_bad: () => shown("在改", "working", "done", "done", "done", "red"),
    used: () => shown("用过了，都对", "done", "done", "done", "done", "done"),
    closed: () => shown("PR 关了", "idle", "done"),
  };
  return Object.hasOwn(steps, work.step) ? steps[work.step]() : null;
}
