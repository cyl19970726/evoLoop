/**
 * Where the pull request of an own Session stands, as its 任务 tab draws it (canvas boards 77 and 78): the words at the top right and the four
 * marks under them. The step is the service's alone to say; this only writes it out. What is not sure is neither ticked nor drawn as failed, and
 * nobody is said to be at it who is not.
 */
import type { OwnSessionWork, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";

/** null: not come to yet. */
export type StepMark = "done" | "now" | "red" | "yours" | "stop" | null;
export type StepTone = "working" | "yours" | "done" | "idle" | "stopped";
export interface WorkShown { words: string; tone: StepTone; marks: StepMark[] }

export const stepNames = ["做", "试", "上线", "真用过"] as const;

const shown = (words: string, tone: StepTone, ...marks: StepMark[]): WorkShown => ({ words, tone, marks: stepNames.map((_, at) => marks[at] ?? null) });

/** Sent back this often, the Leader certainly has it and the trial certainly did not come off: the service's own count. */
const TRIES = 3;

/**
 * `who` tries it, where that is known; `versions` is how often it has been handed in, null before the Task is read; `activity` is the session's,
 * for 在改 is said only of one that is doing something; `next` is the person whose turn it is once it has been tried, where the Task's page would
 * name one. Returns null for a step of a newer service, which is not guessed at.
 */
export function workShown(work: Pick<OwnSessionWork, "step" | "failures" | "why">, who: string | null, versions: number | null, activity: ProjectSessionState,
  next: string | null = null): WorkShown | null {
  const working = activity === "working" || activity === "starting";
  /** What is wrong, and that it is being seen to where it is. */
  const wrong = (words: string, more: string, ...marks: StepMark[]): WorkShown => working ? shown(`${words}${more}`, "working", ...marks) : shown(words, "idle", ...marks);
  const times = work.failures ? `，第 ${work.failures} 次` : "";
  const steps: Record<OwnSessionWorkStep, () => WorkShown> = {
    not_registered: () => shown("还没登记成任务", "idle", "done"),
    // With a why, they are not running: a draft again, none on the pull request, or the service only just up.
    checks_running: () => work.why ? shown("还没到试", "idle", "now") : shown("在跑检查", "working", "now"),
    checks_failed: () => wrong("检查没过", "，它在改", "red"),
    conflict: () => wrong("和主线冲突", "，它在改", "red"),
    trying: () => shown((versions ?? 0) > 1 ? "在试新的一版" : `${who ?? ""}在试`, "working", "done", "now"),
    fixing: () => working ? shown(`在改${times}`, "working", "done", "red") : shown(`没过${times}`, "idle", "done", "red"),
    // The Leader has it for much else than three failures: cancelled, not seen, the checks never passing, nobody to speak as.
    // Stopped at the trial where something was handed in, before it where nothing was; which is not known until the Task is read.
    leader: () => work.failures >= TRIES ? shown("组长在看", "working", "done", "red")
      : versions === null ? shown("停住了", "stopped") : versions ? shown("停住了", "stopped", "done", "stop") : shown("停住了", "stopped", "stop"),
    // The service names nobody who merges it and has told nobody to: who it waits for is not its to say here either.
    to_merge: () => shown(next ? `试过了，等${next}` : "试过了", "idle", "done", "done", "stop"),
    asks_owner: () => shown("等你一句", "yours", "done", "done", "yours"),
    // With a why, it was merged without the trial having come out right.
    to_install: () => shown("合了，等装上", "working", "done", work.why ? null : "done", "now"),
    owner_only: () => shown("装上了，只有你看得到", "done", "done", "done", "done"),
    to_use: () => shown(`${who ?? ""}在再看一遍`, "working", "done", "done", "done", "now"),
    used_bad: () => working ? shown("在改", "working", "done", "done", "done", "red") : shown("上线后不对", "idle", "done", "done", "done", "red"),
    used: () => shown("用过了，都对", "done", "done", "done", "done", "done"),
    closed: () => shown("PR 关了", "idle", "done"),
  };
  return Object.hasOwn(steps, work.step) ? steps[work.step]() : null;
}
