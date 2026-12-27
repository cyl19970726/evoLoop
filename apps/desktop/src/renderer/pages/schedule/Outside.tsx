/**
 * One of what runs on a timer of the computer, opened beside the list: when it runs, how it stands, the last times as far as they can be told, and the
 * box to say what should change. The service only reads these; there is nothing to do to them from here.
 */
import { X } from "lucide-react";
import type { OutsideRoutine } from "@evoloop/contracts/routine-health";
import type { Zone } from "../../../shared/day";
import { outsideLast, outsideNext, outsideNow, outsideRuns, outsideWhen } from "../../../shared/outside-schedules";
import type { TeamMember } from "../../../shared/team";
import { Face } from "../team/Face";
import { Tell } from "../team/Tell";
import { Part } from "./One";
import type { Who } from "./Table";

export function Outside({ item, who, lead, zone, now, onShut, onOpenAgent }: { item: OutsideRoutine; who: Who;
  /** Absent: there is nobody to say it to. */ lead: TeamMember | undefined; zone: Zone; now: number; onShut: () => void; onOpenAgent: (id: string) => void }) {
  const { often, main } = outsideWhen(item, zone), next = item.nextAtUtc ? outsideNext(item, zone, now) : "";
  const last = outsideLast(item, zone, now), runs = outsideRuns(item, zone).reverse(), wrong = item.state === "failed" || item.state === "missed";
  return (
    <>
      <header className="flex flex-none items-center gap-3 px-5 pb-1 pt-4">
        <Face id={who.id} name={who.name} size="head" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="select-text text-[16px] font-semibold [overflow-wrap:anywhere]">{item.title}</h2>
          <span className="text-label text-text-secondary">{who.name}在管</span>
        </div>
        <button type="button" aria-label="关上" onClick={onShut} className="flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-selected hover:text-foreground"><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-3">
        <Part name="什么时候">
          <div className="flex items-center gap-4 rounded-lg border border-border bg-card px-4 py-3">
            <b className="text-[26px] font-semibold leading-8">{main}</b>
            <p className="flex min-w-0 flex-col">
              {often && <span className="font-semibold">{often}</span>}
              {next && <span className="text-text-secondary">下一次 {next}</span>}
            </p>
          </div>
        </Part>
        <Part name="现在">
          <div className="rounded-lg border border-border">
            <p className={`px-4 py-3 ${wrong ? "text-destructive" : ""}`}>{outsideNow(item)}</p>
            {last.map(([name, at]) => <p key={name} className="flex gap-3 border-t border-border px-4 py-2"><span className="w-28 flex-none text-label text-muted-foreground">{name}</span>{at}</p>)}
          </div>
        </Part>
        {runs.length > 0 && <Part name="最近几次">
          <ul className="divide-y divide-border rounded-lg border border-border">
            {runs.map(run => <li key={run.at} className={`px-3 py-2 ${run.ran === "failed" || run.ran === "missed" ? "text-destructive" : ""}`}>{run.words}</li>)}
          </ul>
        </Part>}
      </div>
      {lead && <Tell key={item.id} about={{ key: `schedule:outside:${item.id}`, name: item.title, label: "想改时间或做法", asks: "想改时间或做法，直接说" }} lead={lead} onOpenAgent={onOpenAgent}
        compose={words => `关于定时的事“${item.title}”：${words}`} />}
    </>
  );
}
