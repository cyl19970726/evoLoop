// The reader's own messages that are not settled records yet, drawn as the canvas ChatFlow / ChatSend do:
//  · LocalSendBubble — the message just sent (right-aligned, softened while it goes), then its way through: 已送达, or a red bubble with the reason
//    and what can be done next (重发 / 改一改 / 改成排队发);
//  · QueuedBubble — a saved message that still waits for the round: a dashed bubble with its place in the queue and 改 / 现在就说 / 撤回.
// Both only draw; what the buttons do is the composer's (QueueActions, SendActions).
import { useEffect, useRef, useState } from "react";
import { Button, Icon, MessageBubble, Textarea, cn } from "@evoloop/ui";
import { shortTime } from "../../shared/shanghaiTime";
import { href } from "../../shared/ui/shared";
import { LongMessage } from "./LongMessage";
import { sendStateText, type LocalSend } from "./localSends";
import type { QueueActions, QueueState, SendActions } from "./SessionComposer";

const action = "text-caption";

/** The message a person just sent, from Enter until the timeline carries the saved record. */
export function LocalSendBubble({ send, projectId, actions, now }: { send: LocalSend; projectId: string; actions: SendActions | null; now: number }) {
  const failed = send.state === "failed";
  const unknown = send.state === "unknown";
  const going = send.state === "sending" || send.state === "waiting" || unknown;
  const tone = failed ? "failed" as const : going ? "sending" as const : undefined;
  // A check that has run for a while says how long, so the reader sees it is still being looked at.
  const waited = unknown ? Math.max(0, Math.round((now - send.at) / 1000)) : 0;
  return <article aria-label="我发出的消息" className="flex w-full min-w-0 flex-col items-end gap-1" data-local-send={send.state} data-way={send.way}
    data-workspace-entry={send.id} data-round-source="">
    {send.uploads?.length ? <ul className="m-0 flex list-none flex-wrap justify-end gap-1.5 p-0" data-send-uploads="">{send.uploads.map(item => <li key={item.id}>
      {item.preview ? <img src={item.preview} alt={item.name} title={item.name} className={cn("block h-24 max-w-48 rounded-lg border border-border object-cover", going && "opacity-70")} />
        : <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-raised px-2.5 text-label text-text-secondary"><Icon name="paperclip" size={14} aria-hidden="true" />{item.name}</span>}
    </li>)}</ul> : null}
    <MessageBubble tone={tone}
      footer={<span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1" data-send-state-line="">
        {going && <Icon name="progress" size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        {send.state === "delivered" && <Icon name="check" size={12} aria-hidden="true" />}
        <span role={failed ? "alert" : "status"} className={cn(failed && "font-medium text-destructive")}
          data-sent-result={send.state === "delivered" ? send.converted ? "converted" : send.way === "steer" ? "inserted" : send.way === "start" ? "started" : "queued" : undefined}>{sendStateText(send)}{unknown && waited >= 10 ? ` · 已查 ${waited} 秒` : ""}</span>
        <span>{shortTime(new Date(send.at).toISOString())}</span>
      </span>}>
      <LongMessage text={send.text} identity={send.id} projectId={projectId} />
    </MessageBubble>
    {failed && <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1" data-send-failure="">
      {send.failure?.detail && <details className="min-w-0 text-caption text-text-secondary" data-send-diagnostics=""><summary className="w-fit cursor-pointer hover:text-foreground">诊断信息</summary><p className="mt-1 font-mono [overflow-wrap:anywhere]">{send.failure.detail}</p></details>}
      {send.failure?.exit !== "requeue" || send.way === "queue"
        ? <Button variant="link" className={action} onClick={() => actions?.resend(send)} data-send-resend="">重发</Button>
        : <Button variant="link" className={action} onClick={() => actions?.resend(send, "queue")} data-send-requeue="">改成排队发</Button>}
      {send.failure?.exit === "requeue" && send.way !== "queue" && <Button variant="link" className={action} onClick={() => actions?.resend(send)}>仍然插话重发</Button>}
      <Button variant="link" className={action} onClick={() => actions?.reword(send)} data-send-reword="">改一改</Button>
      <Button variant="link" className={action} onClick={() => actions?.discard(send)}>不发了</Button>
    </div>}
    {send.state === "waiting" && <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1" data-send-waiting="">
      <a className={cn(action, "text-primary hover:underline")} href={href(projectId, "operations")}>去核对上一条</a>
      <Button variant="link" className={action} onClick={() => actions?.reword(send)}>改一改</Button>
      <Button variant="link" className={action} onClick={() => actions?.discard(send)}>不发了</Button>
    </div>}
    {unknown && send.notFound && <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1" data-send-notfound="">
      <Button variant="link" className={action} onClick={() => actions?.check(send)}>再确认一次</Button>
      <Button variant="link" className={action} onClick={() => actions?.resendAsNew(send)} data-send-resend-new="">当它没收到，排队重发</Button>
    </div>}
  </article>;
}

/** A saved message that still waits for the running round: dashed, with its place in line and what can be done with it. */
export function QueuedBubble({ id, messageId, text, position, projectId, state, actions, blockedNote }: {
  id: string; messageId: string; text: string; position: number; projectId: string; state: QueueState; actions: QueueActions | null;
  /** Why this one does not wait in the ordinary way (no message grant): said in place of its place in line. */
  blockedNote?: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing) { box.current?.focus(); box.current?.setSelectionRange(draft.length, draft.length); } }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = state.acting?.id === messageId ? state.acting.kind : null;
  const busy = state.acting !== null;
  const locked = busy || state.blocked;
  const save = async () => {
    if (!draft.trim() || draft.trim() === text.trim()) { setEditing(false); return; }
    const done = await actions?.edit(messageId, draft);
    if (done) setEditing(false);
  };
  return <article aria-label="排队中的消息" className="flex w-full min-w-0 flex-col items-end gap-1" data-workspace-entry={id} data-round-source="" data-queued-message={messageId}>
    <MessageBubble tone="queued"
      footer={editing ? undefined : <span className="flex w-max max-w-[calc(100vw-48px)] flex-wrap items-center justify-end gap-x-3 gap-y-1" data-queue-line="">
        <span className="text-text-secondary">{mine === "withdraw" ? "正在撤回…" : mine === "insert" ? "正在插进这一轮…" : mine === "edit" ? "正在改…" : blockedNote ?? `排第 ${position}`}</span>
        <Button variant="link" className={action} disabled={locked} onClick={() => { setDraft(text); setEditing(true); }} data-queue-edit="">改</Button>
        {state.canInsert && <Button variant="link" className={action} disabled={locked || !!state.insertBlock} title={state.insertBlock ?? "把它插进正在做的这一轮"} onClick={() => actions?.insert(messageId)} data-queue-insert="">现在就说</Button>}
        <Button variant="link" className={action} disabled={locked} onClick={() => actions?.withdraw(messageId)} data-queue-withdraw="">撤回</Button>
      </span>}>
      {editing
        ? <div className="flex w-[min(520px,70vw)] max-w-full flex-col gap-2" data-queue-editor="">
          <Textarea ref={box} value={draft} rows={3} maxLength={16000} aria-label="改这条排队的消息" className="min-h-0 bg-card"
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setEditing(false); } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); } }} />
          <span className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="compact" onClick={() => setEditing(false)}>取消</Button>
            <Button variant="primary" size="compact" disabled={locked || !draft.trim()} onClick={() => void save()} data-queue-save="">{mine === "edit" ? "正在改…" : "保存"}</Button>
          </span>
        </div>
        : <LongMessage text={text} identity={id} projectId={projectId} />}
    </MessageBubble>
  </article>;
}
