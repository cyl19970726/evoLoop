/** 等你: the first one or two large, answered where they are; the rest in a row of small ones, brought up with a press. */
import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { useLink, useSpace, useZone } from "../../data/hooks";
import { topicValue, watchTopic } from "../../data/store";
import { dayOf } from "../../../shared/day";
import type { AppView } from "../../../shared/bridge";
import type { TeamMember } from "../../../shared/team";
import { useElsewhere } from "../agent/elsewhere";
import { Question } from "../agent/Question";
import { Kept, type Slots } from "./slots";
import type { Stop } from "./useStops";
import { since, waitingId, waitingSession, waitingSince, waitingTitle, type Waiting as Item } from "./order";

export interface Answered { id: string; question: string; answer: string; at: number }
/** What was answered here while the window lives, by project: the line that stays behind for the rest of that day. */
const answered = new Map<string, Answered[]>();
export const answeredHere = (spaceId: string): Answered[] => answered.get(spaceId) ?? [];

const app = { kind: "app" } as const;
let watching = false;
export function remember(spaceId: string, item: Answered): void {
  // A project signed out of leaves nothing behind.
  if (!watching) {
    watching = true;
    watchTopic<typeof app, AppView>(app, () => {
      const open = (topicValue(app) as AppView | undefined)?.spaces.map(space => space.id);
      if (open) for (const key of answered.keys()) if (!open.includes(key)) answered.delete(key);
    }, (_before, message) => message);
  }
  answered.set(spaceId, [...answeredHere(spaceId), item]);
}

const kinds = { stage_proposal: "阶段提议", role_proposal: "角色提议", task_question: "任务里的提问" } as const;
/** No space between two Chinese words, one before a number. */
const waited = (time: string): string => /^\d/.test(time) ? `等了 ${time}` : `等了${time}`;
const action = "flex h-[30px] w-fit items-center rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected";

/** `stops`: the agents the person can set going, whose cards come first. */
export function Waiting({ items, slots, stops, stopSlots, renderStop, now, memberOf, onOpenAgent }: {
  items: Item[]; slots: Slots; stops: Stop[]; stopSlots: Slots; renderStop: (stop: Stop) => ReactNode;
  now: number; memberOf: (sessionId: string) => TeamMember | undefined; onOpenAgent: (memberId: string) => void;
}) {
  const online = useLink().state === "online";
  const { id: spaceId } = useSpace(), zone = useZone(), today = dayOf(now, zone);
  const [picked, setPicked] = useState<string | null>(null);
  const byId = new Map(items.map(item => [waitingId(item), item] as const));
  const ids = [...byId.keys()];
  const ordered = slots.order(picked && byId.has(picked) ? [picked, ...ids.filter(id => id !== picked)] : ids);
  const large = ordered.slice(0, 2);
  const small = ordered.slice(2).flatMap(id => byId.get(id) ?? []);
  const stopIds = stopSlots.order(stops.map(stop => stop.id));
  const open = new Set([...ids, ...slots.pinned(), ...stopIds, ...stopSlots.pinned()]);
  const late = useElsewhere().filter(item => item.spaceId === spaceId && dayOf(item.at, zone) === today);
  const receipts = [...answeredHere(spaceId).filter(item => !open.has(item.id) && !late.some(other => other.id === item.id) && dayOf(item.at, zone) === today),
    ...late.filter(item => !open.has(item.id)).map(item => ({ id: item.id, question: item.title, answer: `已经定了：${item.answer}`, at: item.at }))];

  const card = (item: Item): ReactNode => {
    const member = memberOf(waitingSession(item) ?? "");
    const by = member?.name ?? (item.kind === "other" ? kinds[item.item.kind] : null);
    const head = (
      <p className="flex items-center gap-2 px-3 pt-3 text-label text-text-secondary">
        {by && <span>{by}</span>}<span className="text-muted-foreground">{waited(since(waitingSince(item), now))}</span>
      </p>
    );
    const foot = member ? <div className="border-t border-border px-3 py-2"><button type="button" className={action} onClick={() => onOpenAgent(member.id)}>去聊天</button></div> : null;
    if (item.kind === "other") return (
      <section key={waitingId(item)} aria-label={item.item.title} className="appear flex flex-col overflow-hidden rounded-lg border border-line-strong">
        {head}
        <h3 className="flex items-start gap-2.5 px-3 py-2.5 font-semibold"><span aria-hidden="true" className="mt-[7px] size-[7px] flex-none rounded-full bg-warning" /><span className="min-w-0 flex-1 select-text">{item.item.title}</span></h3>
        {item.item.detail && <p className="max-h-[200px] select-text overflow-y-auto whitespace-pre-wrap px-3 pb-2.5 pl-[29px] text-text-secondary">{item.item.detail}</p>}
        <p className="mt-auto border-t border-border px-3 py-2 text-label text-warning">要到工作台里处理</p>
      </section>
    );
    const id = waitingId(item);
    return <Question key={id} pending={item} online={online} className="flex flex-1 flex-col" head={head} foot={foot}
      onPress={(question, answer) => slots.press(id, `定了：${answer}`, { question, answer })}
      onAnswered={() => slots.done(id)} onFailed={refused => slots.failed(id, refused ? "已经定了" : null)} />;
  };
  // A pressed one that is done, or gone, is a line in its own place.
  const slot = (id: string, content: ReactNode): ReactNode => {
    const pin = slots.pin(id), said = late.find(item => item.id === id);
    return (
      <div key={id} ref={slots.slot(id)} className="flex min-w-0 flex-col [&>*]:flex-1">
        {pin?.doneAt ? <Kept line={said ? `已经定了：${said.answer}` : pin.line} height={pin.height} doneAt={pin.doneAt} onLeave={() => { slots.leave(id); if (picked === id) setPicked(null); }} /> : content}
      </div>
    );
  };

  const total = items.filter(item => !slots.pin(waitingId(item))?.doneAt).length + stops.filter(stop => !stopSlots.pin(stop.id)?.doneAt).length;
  return (
    <section aria-label="等你" className="flex flex-col gap-2">
      {(total > 0 || large.length > 0 || stopIds.length > 0) && <h2 className="flex items-baseline gap-2 font-semibold">等你{total > 0 && <span className="text-label font-normal text-muted-foreground">{total} 件</span>}</h2>}
      {stopIds.length > 0 && <div className={`grid items-start gap-3.5 ${stopIds.length > 1 ? "min-[1100px]:grid-cols-2" : ""}`}>{stopIds.map(id => {
        const stop = stops.find(item => item.id === id), pin = stopSlots.pin(id);
        return (
          <div key={id} ref={stopSlots.slot(id)} className="flex min-w-0 flex-col">
            {pin?.doneAt ? <Kept line={pin.line} height={pin.height} doneAt={pin.doneAt} onLeave={() => stopSlots.leave(id)} /> : stop && renderStop(stop)}
          </div>
        );
      })}</div>}
      {large.length > 0 && <div className={`grid items-stretch gap-3.5 ${large.length > 1 ? "min-[1100px]:grid-cols-2" : ""}`}>{large.map(id => { const item = byId.get(id); return slot(id, item && card(item)); })}</div>}
      {small.length > 0 && <ul aria-label="还在等的" className="flex flex-wrap gap-2.5">
        {small.map(item => (
          <li key={waitingId(item)} className="min-w-0 max-w-[380px] flex-[1_1_210px]">
            <button type="button" onClick={() => setPicked(waitingId(item))} className="flex h-[42px] w-full items-center gap-2.5 rounded-lg border border-border px-3 text-left transition-colors duration-150 hover:bg-selected">
              <span aria-hidden="true" className="size-[7px] flex-none rounded-full bg-warning" />
              <span className="min-w-0 flex-1 truncate text-label font-semibold">{waitingTitle(item)}</span>
              <span className="flex-none text-caption text-muted-foreground">{since(waitingSince(item), now)}</span>
            </button>
          </li>
        ))}
      </ul>}
      {/* What was answered stays below what still waits, so nothing is pushed down by it. */}
      {receipts.map(item => (
        <p key={item.id} role="status" className="appear flex items-center gap-2.5 rounded-lg border border-border px-3 py-2">
          <Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" />
          <span className="min-w-0 flex-1 truncate text-text-secondary">{item.question}</span><span className="flex-none font-semibold">{item.answer}</span>
        </p>
      ))}
    </section>
  );
}
