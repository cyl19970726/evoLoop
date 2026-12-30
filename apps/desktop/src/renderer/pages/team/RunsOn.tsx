/**
 * What it all runs on (canvas board 84, at the end): the plans, and the disk and the last good backup of the computer the service is on. What a service
 * does not say is not drawn; what could not be read is said to be so. How much is left of a plan is not there to be read, and not drawn.
 */
import { Check, Server, TriangleAlert, type LucideIcon } from "lucide-react";
import { clockTime, dayOf, readTime } from "../../../shared/day";
import { backupIsOld, gigabytes, type HostHealth } from "../../../shared/health";
import { fromWords } from "../../../shared/subscriptions";
import type { TeamMember } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { AsOf } from "../ReadState";
import { since } from "../today/order";
import { useTrust } from "../trust";
import { Plans, usePlans } from "./Plans";

/** `wrong`: it needs seeing to. `unsure`: not known whether it does; only the sign of it is coloured, its words are read as any other. */
type Look = "good" | "wrong" | "unsure" | "none";
const inks: Record<Look, string> = { good: "", wrong: "text-destructive", unsure: "text-text-secondary", none: "text-text-secondary" };

function Card({ look, icon: Icon, words, beside }: { look: Look; icon: LucideIcon | null; words: string; beside?: string | false }) {
  return (
    <li className={`flex h-11 min-w-0 flex-[1_1_320px] items-center gap-2.5 rounded-lg border border-line-strong bg-card px-4`}>
      {Icon && <Icon size={15} strokeWidth={1.5} aria-hidden="true" className={`flex-none ${inks[look] || "text-text-secondary"}`} />}<b className={`min-w-0 flex-1 truncate font-semibold ${look === "unsure" ? "" : inks[look]}`}>{words}</b>
      {beside && <span className="flex-none whitespace-nowrap text-label tabular-nums text-text-secondary">{beside}</span>}
    </li>
  );
}
function diskCard({ freeBytes, minimumBytes }: NonNullable<HostHealth["disk"]>) {
  if (freeBytes === null) return { look: "unsure" as const, words: "磁盘还剩多少读不出来" };
  const low = minimumBytes !== null && freeBytes < minimumBytes;
  return { look: low ? "wrong" as const : "good" as const, words: `磁盘还剩 ${gigabytes(freeBytes, low || undefined)}`, beside: low && `低于 ${gigabytes(minimumBytes, true)}` };
}
/** Whether it is old, and by how much, goes by when that was read: from an old copy it is not known that none was made since. */
function backupCard({ state, lastGoodAt }: NonNullable<HostHealth["backup"]>, readAt: number, now: number, zone: string | null) {
  if (state === "none") return { look: "none" as const, icon: null, words: "备份情况还没接进来" };
  if (state === "never") return { look: "wrong" as const, icon: TriangleAlert, words: "还没有一次好的备份" };
  if (state === "unknown" || !lastGoodAt) return { look: "unsure" as const, icon: TriangleAlert, words: "备份好没好读不出来" };
  const beside = zone && dayOf(lastGoodAt, zone) === dayOf(now, zone) ? `今天 ${clockTime(lastGoodAt, zone)}` : readTime(lastGoodAt, zone, now);
  return backupIsOld(lastGoodAt, readAt) ? { look: "wrong" as const, icon: TriangleAlert, words: `${since(lastGoodAt, readAt)}没有好的备份了`, beside } : { look: "good" as const, icon: Check, words: "备份好了", beside };
}

/** `members`: each with the Sessions that were theirs today. */
export function RunsOn({ now, zone, members, used }: { now: number; zone: string | null; members: readonly TeamMember[]; used: ReturnType<typeof usePlans> }) {
  const read = useResource("health"), { data } = read, old = useTrust(read) === "old", { plans, missed } = used, cards = !!data && !!(data.disk || data.backup), lost = !data && old;
  if (!plans && !missed && !cards && !lost) return null;
  // Of what is drawn and could not be read again, the oldest.
  const asOf = [plans && used.old && used.read.readAt, cards && old && read.readAt].filter(at => !!at).map(String).sort()[0];
  return (
    <section aria-label="靠什么在跑">
      <div className="flex h-8 items-center gap-2.5"><h2 className="text-[15px] font-semibold">靠什么在跑</h2>
        {plans && zone && <span className="text-caption tabular-nums text-muted-foreground">{fromWords(plans, zone, now)}</span>}
        {asOf && <AsOf words={zone ? `截至 ${readTime(asOf, zone)}` : "没读到最新的"} />}
      </div>
      <div className="flex flex-col gap-2.5">
        {plans ? <Plans plans={plans} members={members} zone={zone} now={now} /> : missed && <p role="status" className="text-text-secondary">几家用了多少没读到</p>}
        {lost && <p role="status" className="text-text-secondary">磁盘和备份没读到</p>}
        {cards && (
          <ul className="flex flex-wrap gap-3">
            {data.disk && <Card icon={Server} {...diskCard(data.disk)} />}
            {data.backup && <Card {...backupCard(data.backup, read.readAt ? Date.parse(read.readAt) : now, now, zone)} />}
          </ul>
        )}
      </div>
    </section>
  );
}
