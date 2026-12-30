/**
 * What the Task itself waits for the person to do, at the top of its page: to take over what was handed to them, to hand in what came of it,
 * or to close what was accepted. What cannot be done from here says where it is done.
 */
import { useRef, useState, type ReactNode } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { CommandOutcome, PageCommandType, Reply } from "../../../shared/bridge";
import { writeDraft } from "../../data/draft";
import { useDraft, useResource, useSpace } from "../../data/hooks";
import { useSettles } from "../agent/settle";
import { Reading } from "../../shell/Reading";
import { NotDone } from "../../shell/NotDone";
import { dimmed, Why } from "../../shell/Why";
import type { Current } from "../trust";
import { useWhenCurrent, type Situation } from "./held";
import { against, type Results } from "./results";
import { checking, readingBack, usePress } from "./send";
import { Story } from "./Spec";
import { useOnScreen } from "./Typed";

export type Run = (command: { type: PageCommandType; operationId: string } & Record<string, unknown>) => Promise<Reply<CommandOutcome>>;

/**
 * Whose hands a personal hand-off leaves its Task in, in words; null: in nobody's by it. Every state is here: a new one does not compile until
 * it is said what it means.
 */
export function givenWords({ state, recipientActorId, assignedBy }: NonNullable<TaskDetail["personalHandoff"]>, me: string, name: (id: string) => string): string | null {
  const mine = recipientActorId === me, who = name(recipientActorId), from = name(assignedBy);
  switch (state) {
    case "assigned": return mine ? "等你接手" : `交给${who}了，还没接`;
    case "accepted": return mine ? "你接手了" : `${who}接手了`;
    case "submitted": return mine ? `结果交上去了，等${from}核对` : `${who}交了结果，等${from}核对`;
    case "returned": return mine ? `已经退回给${from}，等${from}处理` : `${who}退回了，等${from}处理`;
    // Let go by whoever gave it, or checked and recorded as a delivery.
    case "released": case "reviewed": return null;
  }
}

/** Not to be pressed now (`why`): it stays where the keyboard finds it, and says why to who rests on it. */
function Held({ why, disabled, onClick, className, children }: { why: string | null; disabled: boolean; onClick: () => void; className: string; children: ReactNode }) {
  return <Why words={why}><button type="button" aria-disabled={!!why || undefined} disabled={!why && disabled} onClick={() => why || onClick()}
    className={`${className} ${dimmed}`}>{children}</button></Why>;
}

const main = "h-[34px] flex-none rounded-md bg-brand px-3.5 text-label font-semibold text-on-brand disabled:opacity-50";
const other = "h-[34px] flex-none rounded-md border border-line-strong px-3.5 text-label font-semibold hover:bg-selected disabled:opacity-50";

function Box({ label, children }: { label: string; children: ReactNode }) {
  return <section aria-label={label} className="flex max-h-[40%] flex-none flex-col gap-2 overflow-y-auto border-b border-warning bg-card px-5 py-3">{children}</section>;
}

const Yellow = () => <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-warning" />;

/** Why nothing is to be pressed; null: it may. */
const held = (online: boolean, current: Current): string | null => !online ? "现在离线，接上以后再点" : current === "old" ? "没读到最新的任务，先不能点" : null;

/** What has become of a press. `holding`: it waits for the latest to be read. Why nothing is to be pressed is on the buttons. */
function State({ press, holding, note }: { press: ReturnType<typeof usePress>; holding: boolean; note: string | null }) {
  return <>
    {note && <p role="status" className="text-label">{note}</p>}
    {holding && <Reading what="正在核对最新的" />}
    {press.taken && <Reading what={readingBack} />}
    {!press.busy && press.out && <Reading what={checking} />}
    {press.trouble && <NotDone className="text-label">{press.trouble}</NotDone>}
  </>;
}

/** What was handed over, in the words it was handed over with; where they are not to be had, what the Task itself says. */
function Asked({ words, detail }: { words: string | null | undefined; detail: TaskDetail }) {
  if (words === undefined) return null;
  return words === null ? <div className="max-h-32 flex-none overflow-y-auto"><Story detail={detail} /></div> : <p className="select-text whitespace-pre-wrap">{words}</p>;
}

export function Handoff({ situation, detail, me, name, online, current, may, run }: {
  situation: Situation; detail: TaskDetail; me: string; name: (id: string) => string; online: boolean; current: Current;
  /** The service lets this identity answer a hand-off. */
  may: boolean; run: Run;
}) {
  const { id: spaceId } = useSpace(), handoff = detail.personalHandoff!, { task } = detail, mine = handoff.recipientActorId === me;
  // Why it cannot be taken, and what came of it: two things to say, each with its own box.
  const reasonKey = `words:${task.id}:${task.currentRevisionId}:handoff-return`, resultKey = `words:${task.id}:${task.currentRevisionId}:handoff-result`;
  const [reason, setReason] = useDraft(reasonKey), [result, setResult] = useDraft(resultKey);
  const press = usePress(`task-out:${task.id}:${task.currentRevisionId}:handoff`, said => handoff.version > Number(said[2]), ([action, evidence, , aside]) => {
    const words = action === "accept" ? aside : evidence;
    if (words) writeDraft(spaceId, action === "submit" ? resultKey : reasonKey, words);
  });
  // Every answer writes its own words over the note: what was to be done is in the step that handed it over.
  const history = useResource("taskHandoffs", task.id);
  // Only from a history that has this very step: one read before it would give what an earlier hand-off asked for.
  const steps = history.data?.items.some(item => item.version === handoff.version) ? history.data.items : [];
  const asked = handoff.state === "assigned" ? handoff.note : steps.find(item => item.state === "assigned" && item.version <= handoff.version)?.note
    ?? (!history.data && history.freshness === "checking" ? undefined : null);
  // Words left in the box open it again: they are not kept behind a button.
  const [turningDown, setReturning] = useState<boolean | null>(null), [wanted, setWanted] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null), settles = useSettles();
  const stale = handoff.taskRevisionId !== task.currentRevisionId, why = held(online, current);
  const off = press.locked || !!why;
  // Held: what was pressed is fixed until it is done or let go.
  const taking = handoff.state === "assigned", refusing = taking || stale, returning = turningDown ?? (taking && reason !== ""), boxed = !taking || returning || stale;
  const sent = press.out ?? press.taken;
  const typed = sent && sent.said[0] !== "accept" ? sent.said[1]! : refusing ? reason : result;
  const send = (action: "accept" | "return" | "submit", evidence: string, aside: string) => void press.press([action, evidence, String(handoff.version), aside],
    operationId => run({ type: "task.handoff.respond", operationId, taskId: task.id, expectedVersion: handoff.version, action, evidence }),
    // Once written down with its operation the box is emptied: it comes back only if this does not get through.
    () => (action === "submit" ? setResult : setReason)(""));
  const hold = useWhenCurrent<["accept" | "return" | "submit", string, string]>(current, situation, args => send(...args));
  const answer = (action: "accept" | "return" | "submit", evidence: string) => hold.press([action, evidence, action === "accept" ? reason : ""]);
  const written = (action: "return" | "submit") => {
    if (!typed.trim()) { setWanted(true); box.current?.focus(); return; }
    answer(action, typed.trim());
  };
  const from = name(handoff.assignedBy);
  useOnScreen(mine && may && boxed && handoff.state !== "submitted" && handoff.state !== "returned" ? [refusing ? reasonKey : resultKey] : []);
  if (!mine) return (
    <Box label="等你核对">
      <h2 className="text-body font-semibold">{name(handoff.recipientActorId)}{handoff.state === "returned" ? "退回来了，等你看" : "交回来了，等你核对"}</h2>
      <Asked words={asked} detail={detail} />
      <p className="select-text whitespace-pre-wrap font-semibold">{handoff.note}</p>
      <p>{handoff.state === "returned" ? "改好再交给谁，" : "通过还是退回，"}在网页工作台办</p>
    </Box>
  );
  if (handoff.state === "submitted" || handoff.state === "returned") return (
    <Box label="交接">
      <p role="status" className="font-semibold">{handoff.state === "submitted" ? `结果交上去了，等${from}核对` : `已经退回给${from}`}</p>
      <Asked words={asked} detail={detail} />
    </Box>
  );
  return (
    <Box label={taking ? "等你接手" : "你接手的"}>
      <h2 className="text-body font-semibold">{taking ? `${from}交给你接手` : "你接手了，做完在这里交结果"}</h2>
      <Asked words={asked} detail={detail} />
      {stale && <p className="flex items-center gap-2"><Yellow />任务改过了，只能退回</p>}
      {!may ? <p>用接手人的身份在网页工作台办</p> : (
        <div ref={settles} className="flex flex-col gap-2">
          {boxed && <textarea ref={box} rows={2} maxLength={4000} readOnly={press.locked || hold.holding} aria-label={refusing ? "为什么接不了" : "结果"} aria-invalid={wanted && !typed.trim()}
            placeholder={refusing ? "为什么接不了" : "结果是什么"} value={typed} onChange={event => { setWanted(false); (refusing ? setReason : setResult)(event.target.value); }}
            className="select-text rounded-md border border-line-strong bg-transparent px-2.5 py-2 outline-none aria-invalid:border-destructive focus-visible:shadow-[var(--focus-ring)]" />}
          <span className="flex gap-2">
            {taking && !stale && !returning && <Held why={why} className={main} disabled={off || hold.holding} onClick={() => answer("accept", "接手了")}>接过来</Held>}
            {!taking && !stale && <Held why={why} className={main} disabled={off || hold.holding} onClick={() => written("submit")}>交结果</Held>}
            {taking && !stale && !returning && <button type="button" className={other} disabled={press.locked || hold.holding} onClick={() => setReturning(true)}>接不了</button>}
            {(returning || stale) && <Held why={why} className={other} disabled={off || hold.holding} onClick={() => written("return")}>退回给{from}</Held>}
            {returning && !stale && <button type="button" className={other} disabled={hold.holding} onClick={() => { setReturning(false); setWanted(false); }}>不退了</button>}
          </span>
        </div>
      )}
      <State press={press} holding={hold.holding} note={hold.note} />
    </Box>
  );
}

export function Close({ situation, detail, deliveryId, accepted, found, online, current, may, run }: {
  situation: Situation; detail: TaskDetail; deliveryId: string;
  /** What the one asked to accept wrote of it. */
  accepted: string;
  /** What was found of the delivery: what still stands against it is said as the tab of the acceptance says it. */
  found: Results; online: boolean; current: Current;
  /** The service lets this identity close a Task. */
  may: boolean; run: Run;
}) {
  const { task } = detail, settles = useSettles(), why = held(online, current);
  const press = usePress(`task-out:${task.id}:${deliveryId}:close`, () => task.state === "done");
  const hold = useWhenCurrent<string>(current, situation, accepted => void press.press([accepted], operationId => run({ type: "task.close", operationId, taskId: task.id,
    expectedVersion: task.version, deliveryId, acceptanceResult: "met", acceptanceEvidence: accepted, reason: "在客户端任务页确认收尾" })));
  return (
    <Box label="等你收尾">
      <h2 className="text-body font-semibold">{found.failed ? "验收 " : ""}{against(found)?.words ?? "验收过了"}，等你收尾</h2>
      {may ? <>
        <span ref={settles}><Held why={why} className={main} disabled={press.locked || hold.holding}
          onClick={() => hold.press(accepted)}>关掉这件任务</Held></span>
      </> : <p>请项目所有者在网页工作台关</p>}
      <State press={press} holding={hold.holding} note={hold.note} />
    </Box>
  );
}
