// What the sidebar writes after 目标与里程碑 (canvas board 外壳): how far the goal's due date is. It is the read 今天 makes for its own first line
// (same query key, readDailyGoals), so the two cannot disagree; on other pages it is one read per project. Nothing is written while the goals are
// not read, when the project has more than one goal, or when the goal states no due date: the entry then carries no figure, never a guess.
import { useProjectQuery } from "../../shared/query";
import { dayNumberOf } from "../../shared/dayTime";
import { useTodayKey } from "./briefReads";
import { goalDigest } from "./dailyReport";
import { readDailyGoals } from "./dailyReportReads";

export interface GoalDaysLeft {
  /** 还有 2 天 / 今天到期 / 已过 3 天. */
  text: string;
  /** The whole sentence, for the hover hint and a screen reader: 目标 2026-12-10 到期（还有 2 天）. */
  label: string;
  /** The due date has passed. */
  late: boolean;
}

/** Pure, for the tests: the words for one goal's outcome on a given day, or null when it states no due date. */
export function goalDaysLeft(outcome: string | undefined, todayKey: string): GoalDaysLeft | null {
  const label = goalDigest(outcome, todayKey).deadline;
  const inside = /（(.+)）$/u.exec(label)?.[1];
  return inside ? { text: inside, label, late: inside.startsWith("已过") } : null;
}

export function useGoalDaysLeft(projectId: string, enabled = true): GoalDaysLeft | null {
  const todayKey = useTodayKey();
  const goals = useProjectQuery(projectId, ["today", "daily-goals"], () => readDailyGoals(projectId), { enabled, retry: false });
  if (!goals.data?.complete || goals.data.goals.length !== 1 || dayNumberOf(todayKey) === null) return null;
  return goalDaysLeft(goals.data.goals[0]!.outcome, todayKey);
}
