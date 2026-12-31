/**
 * A stop on the strip (board 145): what the card of a stop says, on the box. 环环 and the title stay in the row, with the button; where it stopped
 * and the rest unfold upward, and are open until folded.
 */
import { ChevronDown, ChevronUp } from "lucide-react";
import { Buddy } from "./Buddy";
import { useSettles } from "./settle";
import { Dock, SaidLine } from "./PlanBar";
import { longAgo, StopBody } from "./RowView";
import type { Row } from "./rows";
import type { Line } from "./line";
import { stoppedAt, stopLines } from "./stopLines";
import { GoButton, Mark, type Latest } from "./StopCard";
import { unheard } from "./Release";

/** `row` null: it is held, with no stopped Turn to say it on. */
/** `note`: what stands under the title when nothing else does. `halting`: what it opened is still being stopped. */
export function Stopped({ row, latest, said, note, halting, folded, fold }: { row: Extract<Row, { kind: "failure" }> | null; latest: Latest; said: Line | null; note: string | null; halting: boolean; folded: boolean; fold: () => void }) {
  const { card, go, hold } = latest, settles = useSettles();
  const still = row ? longAgo(row.turn.completedAt) : longAgo(hold?.since ?? null);
  // Why it stands is not read yet: the mark that turns, and nothing to unfold.
  const unfolds = !!row && !!card.title && (hold?.state !== "resuming" && stopLines(row.plan?.body ?? null, stoppedAt(row.at)).length > 0
    || !!latest.another || row.changed > 0 || !!row.turn.failure || row.turn.state === "interrupted"), unfolded = unfolds && !folded;
  // What did not go through comes before what is only not known, and why this button's press did not before what the box last could not do.
  const pressed: Line | null = go?.trouble ? { words: go.trouble, tone: go.trouble === unheard ? "unsure" : "bad" } : null;
  const why: Line | null = pressed?.tone === "bad" ? pressed : said?.tone === "bad" ? said : halting ? null : pressed ?? said;
  const under = halting ? "正在停" : card.line ?? note;
  const Chevron = unfolded ? ChevronDown : ChevronUp;
  return (
    <Dock unfolded={unfolded}>
      <section ref={settles} aria-label={row ? "这一轮停了" : card.title ? "停住了" : undefined} className="flex min-h-0 flex-col">
        {/* It unfolds upward where it is come to as it stops; one that stopped long ago is found standing. */}
        {unfolded && <div className={`grid min-h-0 grid-rows-[1fr] pt-1.5 has-[>div:empty]:hidden border-b border-border transition-[grid-template-rows] duration-200 motion-reduce:transition-none ${still ? "" : "starting:grid-rows-[0fr]"}`}>
          <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto p-4 empty:hidden *:flex-none" tabIndex={0}>
            <StopBody row={row} latest={latest} />
          </div>
        </div>}
        <div className="flex min-h-14 flex-none items-center gap-3 py-1 pl-3 pr-4">
          {/* 环环 stays at the left of the strip, also where a card would turn a ring: coming back, or why it stopped still being read. */}
          <span role={card.mark === "spin" && !card.title ? "img" : undefined} aria-label={card.mark === "spin" && !card.title ? "正在读" : undefined} className="flex w-7 flex-none justify-center">
            {card.mark === "spin" ? <Buddy mood="think" size={28} /> : <Mark mark={card.mark} title={card.title} still={still} size={28} />}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-label font-semibold" title={card.title || undefined}>{card.title}</h3>
            {why ? <SaidLine said={why} /> : under && <p role={halting || hold?.state === "released" || !card.line ? "status" : undefined} className="text-caption text-text-secondary">{under}</p>}
          </div>
          {go && <GoButton go={go} />}
          {unfolds && <button type="button" aria-expanded={unfolded} aria-label={unfolded ? "收起停在哪" : "展开停在哪"} onClick={fold} className="flex size-8 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected">
            <Chevron size={16} aria-hidden="true" />
          </button>}
        </div>
      </section>
    </Dock>
  );
}
