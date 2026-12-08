// Shared hold summary for the banner, the overview and 待我处理.
import { useResetDeadline } from "../useResetDeadline";
import { holdLine, quotaOverdueAt, type HoldSummary } from "../providerHoldPresentation";
import { useSessionName } from "./RecordName";

/** The sentence itself: it names the first affected agent once that name is read (alone when it is the only one, "X 等 N 个" otherwise). */
export function useHoldSentence(projectId: string, summary: HoldSummary | null): string | null {
  const first = summary?.sessionIds[0];
  const name = useSessionName(projectId, first ? `owned:${first}` : null);
  const now = Date.now();
  const future = summary?.holds.map(hold => quotaOverdueAt(hold.quotaResetAt)).filter(at => at > now) ?? [];
  useResetDeadline(Math.min(...future));
  return summary ? holdLine(summary, name.state === "named" ? name.name : null, now) : null;
}
export function HoldSentence({ projectId, summary }: { projectId: string; summary: HoldSummary | null }) {
  return <>{useHoldSentence(projectId, summary)}</>;
}
