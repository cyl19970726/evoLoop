/**
 * What the Task itself waits for the person to do, at the top of its page: to take over what was handed to them, to hand in what came of it,
 * or to close what was accepted. What cannot be done from here says where it is done.
 */
import { useRef, useState, type ReactNode } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { CommandOutcome, PageCommandType, Reply } from "../../../shared/bridge";
import { useDraft } from "../../data/hooks";
import { useSettles } from "../agent/settle";
import type { Current } from "../trust";
import { checking, readingBack, usePress } from "./send";

export type Run = (command: { type: PageCommandType; operationId: string } & Record<string, unknown>) => Promise<Reply<CommandOutcome>>;

/** A hand-off that still stands: somebody has the Task, or has handed in and waits to be checked. */
export const handedTo = (detail: Pick<TaskDetail, "task" | "personalHandoff">) => {
  const handoff = detail.personalHandoff;
  return handoff && detail.task.state !== "done" && detail.task.state !== "cancelled" && ["assigned", "accepted", "submitted"].includes(handoff.state) ? handoff : null;
};

const main = "h-[34px] flex-none rounded-md bg-brand px-3.5 text-label font-semibold text-on-brand disabled:opacity-50";
const other = "h-[34px] flex-none rounded-md border border-line-strong px-3.5 text-label font-semibold hover:bg-selected disabled:opacity-50";

function Box({ label, children }: { label: string; children: ReactNode }) {
  return <section aria-label={label} className="flex max-h-[40%] flex-none flex-col gap-2 overflow-y-auto border-b border-warning bg-card px-5 py-3">{children}</section>;
}

/** Why nothing is to be pressed; null: it may. */
const held = (online: boolean, current: Current): string | null => !online ? "现在离线，接上以后再点" : current === "old" ? "没读到最新的任务，先不能点" : null;

function State({ press, why }: { press: ReturnType<typeof usePress>; why: string | null }) {
  return <>
    {press.taken && <p role="status" className="text-label text-text-secondary">{readingBack}</p>}
    {!press.busy && press.out && <p role="status" className="text-label text-text-secondary">{checking}</p>}
    {why && <p role="status" className="text-label text-warning">{why}</p>}
    {press.trouble && <p role="alert" className="text-label text-warning">{press.trouble}</p>}
  </>;
}

export function Handoff({ detail, me, name, online, current, may, run }: {
  detail: TaskDetail; me: string; name: (id: string) => string; online: boolean; current: Current;
  /** The service lets this identity answer a hand-off. */
  may: boolean; run: Run;
}) {
  const handoff = detail.personalHandoff!, { task } = detail, mine = handoff.recipientActorId === me;
  const press = usePress(`task-out:${task.id}:${task.currentRevisionId}:handoff`, said => handoff.version > Number(said[2]));
  const [typed, setTyped] = useDraft(`words:${task.id}:${task.currentRevisionId}:handoff`);
  const [returning, setReturning] = useState(false), [wanted, setWanted] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null), settles = useSettles();
  const stale = handoff.taskRevisionId !== task.currentRevisionId, why = held(online, current);
  const off = press.locked || !!why || current !== "current";
  const answer = (action: "accept" | "return" | "submit", evidence: string) => void press.press([action, evidence, String(handoff.version)],
    operationId => run({ type: "task.handoff.respond", operationId, taskId: task.id, expectedVersion: handoff.version, action, evidence }));
  const written = (action: "return" | "submit") => {
    if (!typed.trim()) { setWanted(true); box.current?.focus(); return; }
    answer(action, typed.trim());
  };
  const from = name(handoff.assignedBy);
  if (!mine) return (
    <Box label="等你核对">
      <h2 className="text-heading">{name(handoff.recipientActorId)}{handoff.state === "returned" ? "退回来了，等你看" : "交回来了，等你核对"}</h2>
      <p className="select-text whitespace-pre-wrap">{handoff.note}</p>
      <p className="text-text-secondary">{handoff.state === "returned" ? "改好再交给谁，" : "通过还是退回，"}到网页工作台这件任务的页上办。</p>
    </Box>
  );
  if (handoff.state === "submitted" || handoff.state === "returned") return (
    <Box label="交接">
      <p role="status" className="font-semibold">{handoff.state === "submitted" ? `结果交上去了，等${from}核对` : `已经退回给${from}`}</p>
    </Box>
  );
  const taking = handoff.state === "assigned", box2 = !taking || returning || stale;
  return (
    <Box label={taking ? "等你接手" : "你接手的"}>
      <h2 className="text-heading">{taking ? `${from}交给你接手` : "你接手了，做完在这里交结果"}</h2>
      <p className="select-text whitespace-pre-wrap">{handoff.note}</p>
      {stale ? <p className="text-warning">任务改过了，这份交接是旧版的，只能退回。</p>
        : taking && <p className="text-text-secondary">点“接过来”就算你接手，做完回到这里交结果。</p>}
      {!may ? <p className="text-warning">这个身份办不了，请用接手人的身份在网页工作台上办。</p> : (
        <div ref={settles} className="flex flex-col gap-2">
          {box2 && <textarea ref={box} rows={2} maxLength={4000} readOnly={press.locked} aria-label={taking || stale ? "为什么接不了" : "结果"} aria-invalid={wanted && !typed.trim()}
            placeholder={taking || stale ? "为什么接不了" : "结果是什么"} value={typed} onChange={event => { setWanted(false); setTyped(event.target.value); }}
            className="select-text rounded-md border border-line-strong bg-transparent px-2.5 py-2 outline-none aria-invalid:border-warning focus-visible:shadow-[var(--focus-ring)]" />}
          <span className="flex gap-2">
            {taking && !stale && !returning && <button type="button" className={main} disabled={off} onClick={() => answer("accept", "接手了")}>接过来</button>}
            {!taking && !stale && <button type="button" className={main} disabled={off} onClick={() => written("submit")}>交结果</button>}
            {taking && !stale && !returning && <button type="button" className={other} disabled={press.locked} onClick={() => setReturning(true)}>接不了</button>}
            {(returning || stale) && <button type="button" className={other} disabled={off} onClick={() => written("return")}>退回给{from}</button>}
            {returning && !stale && <button type="button" className={other} onClick={() => { setReturning(false); setWanted(false); }}>不退了</button>}
          </span>
        </div>
      )}
      <State press={press} why={may ? why : null} />
    </Box>
  );
}

export function Close({ detail, deliveryId, accepted, online, current, may, run }: {
  detail: TaskDetail; deliveryId: string;
  /** What the one asked to accept wrote of it. */
  accepted: string; online: boolean; current: Current;
  /** The service lets this identity close a Task. */
  may: boolean; run: Run;
}) {
  const { task } = detail, settles = useSettles(), why = held(online, current);
  const press = usePress(`task-out:${task.id}:${deliveryId}:close`, () => task.state === "done");
  return (
    <Box label="等你收尾">
      <h2 className="text-heading">验收过了，等你收尾</h2>
      {may ? <>
        <p className="text-text-secondary">看一眼交来的东西，没有要改的就关掉这件任务。</p>
        <span ref={settles}><button type="button" className={main} disabled={press.locked || !!why || current !== "current"}
          onClick={() => void press.press([accepted], operationId => run({ type: "task.close", operationId, taskId: task.id, expectedVersion: task.version, deliveryId,
            acceptanceResult: "met", acceptanceEvidence: accepted, reason: "在客户端任务页确认收尾" }))}>关掉这件任务</button></span>
      </> : <p className="text-warning">这个身份关不了，请项目所有者在网页工作台这件任务的页上关。</p>}
      <State press={press} why={may ? why : null} />
    </Box>
  );
}
