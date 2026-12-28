/** The plans it all runs on (canvas board 84): how much of each was used today, by whom the most, and whether it answers now. */
import { useEffect } from "react";
import type { SubscriptionsToday } from "@evoloop/contracts/subscriptions";
import { apartRows, countedToday, planRows, type PlanLook, type PlanRow } from "../../../shared/subscriptions";
import type { TeamMember } from "../../../shared/team";
import { ask, useLink, useResource, useSpace, useZone } from "../../data/hooks";
import { useTrust } from "../trust";
import { colourOf } from "./Face";

const looks: Record<PlanLook, { dot: string; ink: string }> = {
  good: { dot: "bg-(--role-green)", ink: "" }, wrong: { dot: "bg-destructive", ink: "text-destructive" }, going: { dot: "bg-running", ink: "" }, none: { dot: "bg-idle", ink: "text-text-secondary" },
};

/** `plans`: null while there is nothing of today to draw. `missed`: there should be, and it could not be read. */
export function usePlans(now: number) {
  const { id: spaceId } = useSpace(), zone = useZone(), link = useLink().state, read = useResource("subscriptions"), old = useTrust(read) === "old", { data } = read;
  // No event says that any of it changed. Asked for whenever this page is opened: the boxes of the chats look at it too, so the client does not take
  // that for somebody beginning to look.
  useEffect(() => { void ask("resource.refresh", { spaceId, ref: { name: "subscriptions" } }); }, [spaceId]);
  // The day turned: nothing of it is today's. Asked again when the link comes back.
  const past = data?.book === "read" && !countedToday(data, now);
  useEffect(() => { if (past) void ask("resource.refresh", { spaceId, ref: { name: "subscriptions" } }); }, [past, link, spaceId]);
  return { read, old, plans: data?.book === "read" && zone && !past ? data : null, missed: data?.book === "unreadable" || old && (!data || past) };
}

/** Where there is no room it goes on in the next line, and only at a place where one may stop. */
const Broken = ({ words }: { words: string }) => words.split(/(?<=，)|(?=（)/).map(part => <span key={part} className="inline-block whitespace-nowrap">{part}</span>);

/** The second of two in the same colour is darker, so that one sees where it begins. */
function Bar({ parts, elsewhere }: Pick<PlanRow, "parts" | "elsewhere">) {
  return (
    <span aria-hidden="true" className="flex h-2 min-w-0 overflow-hidden rounded-sm bg-selected">
      {parts.map(({ member, share }, n) => <span key={member ?? "rest"} title={member ? undefined : elsewhere ?? undefined} className={`h-full flex-none ${member ? "" : "bg-idle"}`}
        style={{ width: `${share * 100}%`, ...member && { background: colourOf(member) }, ...member && n > 0 && parts[0]!.member && colourOf(parts[0]!.member) === colourOf(member) && { opacity: .7 } }} />)}
    </span>
  );
}

export function Plans({ plans, members, zone, now }: { plans: SubscriptionsToday; members: readonly TeamMember[]; zone: string | null; now: number }) {
  return (
    <div className="@container">
      <ul aria-label="几家用了多少" className="grid grid-cols-[auto_minmax(3rem,1fr)_auto_minmax(0,auto)_auto] gap-x-3.5 rounded-lg border border-line-strong bg-card px-4 py-1.5">
        {planRows(plans, members, zone, now).map(({ key, name, parts, amount, most, elsewhere, look, words, hover }) => (
          <li key={key} aria-label={name} className="col-span-full grid min-h-7 grid-cols-subgrid items-center">
            <span className="whitespace-nowrap">{name}</span>
            <Bar parts={parts} elsewhere={elsewhere} />
            <span className="whitespace-nowrap text-right tabular-nums">{amount}</span>
            <span className="col-start-4 hidden min-w-0 overflow-hidden text-text-secondary @[570px]:flex">{most.length > 0 && <><span className="truncate" title={most.join("、")}>{most.join("、")}</span><span className="flex-none whitespace-pre">{/\w$/.test(most.at(-1)!) ? " 用得多" : "用得多"}</span></>}</span>
            {words ? <span title={hover ?? undefined} className={`col-start-5 flex items-center justify-self-end tabular-nums ${looks[look].ink}`}><span aria-hidden="true" className={`mr-2 size-[7px] flex-none rounded-full ${looks[look].dot}`} /><span><Broken words={words} /></span></span> : null}
          </li>
        ))}
        {apartRows(plans, zone, now).map(({ key, name, amount, since }) => (
          <li key={`apart:${key}`} aria-label={name} className="col-span-full grid min-h-7 grid-cols-subgrid items-center">
            <span className="col-span-2 min-w-0"><Broken words={name} /></span><span className="whitespace-nowrap text-right tabular-nums">{amount}</span><span className="col-span-2 justify-self-end whitespace-nowrap tabular-nums text-text-secondary">{since}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
