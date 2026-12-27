/** What came of one agent's work in the last seven days (canvas board 43): full green was really used, stripes were handed over. */
import { weekOf } from "../../../shared/person";
import { useZone } from "../../data/hooks";
import { Age } from "../ReadState";
import { useGiven, useRows } from "./given";
import "../goals/goals.css";

/** The tallest bar, in pixels. */
const tallest = 66;
const Key = ({ look, name }: { look: string; name: string }) => <span className="flex items-center gap-[7px] text-label text-text-secondary"><span aria-hidden="true" className={`size-3 rounded-[3px] ${look}`} />{name}</span>;

export function WeekWork({ id, now }: { /** TeamMember.id */ id: string; now: number }) {
  const zone = useZone(), { read, map, sessions, missed } = useGiven(id), rows = useRows(), back = rows.at && new Set([...rows.at].flatMap(([task, at]) => at.back ? [task] : [])), week = map && sessions && zone ? weekOf(map, sessions, now, zone, back) : null;
  if (!week) return !missed ? null : <section aria-label="这周" className="flex flex-col gap-2"><h2 className="text-[15px] font-semibold">这周</h2><p role="status">没读到</p></section>;
  if (!week.used && !week.handed && !week.rework && !rows.missed) return null;
  const most = Math.max(...week.days.map(day => day.used + day.handed)), high = (count: number) => Math.round(tallest * count / most);
  const beside = [week.handed && `交了 ${week.handed} 件`, week.rework ? `${rows.more ? "至少 " : ""}${week.rework} 件在返工` : rows.missed && "在返工的没读到"].filter(Boolean).join("，");
  return (
    <section aria-label="这周" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h2 className="text-[15px] font-semibold">这周真用过 {week.used} 件</h2>
        {beside && <span className="text-label text-text-secondary">{beside}</span>}
        <Age read={read} />
        {most > 0 && <span className="ml-auto flex gap-4"><Key look="bg-(--role-green)" name="真用过" /><Key look="goal-stripes" name="交了" /></span>}
      </div>
      {most > 0 && (
        <ol className="flex items-end gap-3.5 rounded-lg border border-line-strong bg-card px-4 pb-2 pt-3.5">
          {week.days.map(({ day, name, used, handed }) => (
            <li key={day} aria-label={`周${name}，真用过 ${used} 件，交了 ${handed} 件`} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-label text-text-secondary">
              {used + handed > 0 && <span className="tabular-nums">{used + handed}</span>}
              <span aria-hidden="true" className="flex w-full max-w-11 flex-col gap-px overflow-hidden rounded-t-[3px]">
                {handed > 0 && <span className="goal-stripes" style={{ height: high(handed) }} />}
                {used > 0 && <span className="bg-(--role-green)" style={{ height: high(used) }} />}
              </span>
              <span className="text-caption">{name}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
