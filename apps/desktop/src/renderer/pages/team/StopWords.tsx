/** Who stands still, why, for how long, and what is being done about it: one sentence, the same wherever a stop is told. */
import { useResourceIf, useSpace } from "../../data/hooks";
import type { TeamMember } from "../../../shared/team";
import { seenTo } from "../../../shared/team-day";
import { stopWords } from "../../../shared/waiting";
import { knownName } from "../task/side";
import { since } from "../today/order";
import type { Stop } from "../today/useStops";
import { useTrust } from "../trust";
import { followWords } from "./handed";

export function StopWords({ stop, members, zone, now, loud = false }: { stop: Stop; members: readonly TeamMember[]; zone: string | null; now: number; /** In red: nothing around it says that it is a stop. */ loud?: boolean }) {
  const { actorId } = useSpace(), long = stop.since && since(stop.since, now);
  // Who sees to it, how, and when it is looked at again: only what was written down since it stopped. Not read, or only as it was before, is not the same as nobody.
  const written = useResourceIf("taskFollowUp", stop.taskId ?? null), fresh = useTrust(written) === "fresh", unread = stop.taskId === undefined || stop.taskId !== null && !(written.data && fresh);
  const seen = seenTo(written.data?.followUp, stop.since);
  return <><b className={`font-semibold ${loud ? "text-destructive" : ""}`}>{stop.member.name}{stopWords(stop.cause)}</b><span className="text-text-secondary">{long && `，${long}${/^\d/.test(long) ? "了" : ""}`}。{seen ? `${followWords(seen, knownName(seen.by, actorId, members), zone, now, fresh)}。` : unread && "谁在管还没读到。"}</span></>;
}
