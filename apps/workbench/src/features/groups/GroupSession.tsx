// A group's own session keeps the agent page (canvas board GroupAgent): under the header it says which group it serves (channel, 服务对象,
// 本群负责人), and when a customer message waited past the limit the owner decides there: 我来回（接管这个群）, 让它再试一次, 先停这个群. Taking a
// group over or stopping it is recorded on the roster and then told to the session; the assistant stops only once it has that message, so the
// card says what became of it (groupNotice.ts) and offers to send it again. The right column adds the group's health today, where its messages
// come from and what it may do.
import * as React from "react";
import { hasDecisionAuthority } from "@evoloop/contracts";
import { Button, Meter, cn } from "@evoloop/ui";
import { useCommand, type MutationContext } from "../../shared/command";
import { pageLink } from "../../shared/ui/pageBlocks";
import { AudienceChip, ChannelMark, GroupState, ownerText } from "./GroupParts";
import { clock, dayKey, flagSentence, minutesText, monthDay, readGroup, type GroupReading } from "./groupModel";
import { canSendAgain, noticeId, noticeStatus, noticeWords, told } from "./groupNotice";
import { useNotice, useRoster } from "./groupReads";
import { rosterHref } from "./TeamGroups";

function useGroupOf(projectId: string, sessionId: string | null): { reading: GroupReading | null; unread: boolean; reread(): void } {
  const roster = useRoster(projectId, !!sessionId);
  const group = roster.data?.items.find(item => item.sessionId === sessionId) ?? null;
  return { reading: group ? readGroup(group, Date.now()) : null, unread: roster.isError && roster.data === undefined, reread: () => void roster.refetch() };
}

/** Under the agent page's header: which group this session serves, and what waits on its owner. Nothing for a session that serves no group. */
export function GroupSessionBanner({ context, sessionId }: { context: MutationContext; sessionId: string | null }) {
  const { reading, unread, reread } = useGroupOf(context.projectId, sessionId);
  const notice = useNotice(context.projectId, reading?.group ?? null);
  const update = useCommand(context, reading ? String(reading.group.version) : undefined, { onStale: reread });
  const post = useCommand(context);
  const [done, setDone] = React.useState<string | null>(null);
  // The group read again after a change (ours or someone else's): what is on screen is the new version, so the next action starts from it.
  const version = reading?.group.version;
  React.useEffect(() => { update.rebase(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (sessionId && unread) return <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-warning" role="alert" data-group-unread="">
    群名册没读到，看不出这个智能体有没有在服务某个群。<Button variant="link" size="inline" onClick={reread}>重读</Button></p>;
  if (!reading || !sessionId) return null;
  const { group, word } = reading;
  const now = Date.now();
  const canDecide = hasDecisionAuthority(context.principal, context.projectId, "management");
  const busy = update.busy || post.busy || update.unconfirmed || post.unconfirmed || context.blocked;
  const tell = (content: string, after: string, messageId: string = crypto.randomUUID()) => void post.submit(() => ({ type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content }),
    () => { setDone(after); reread(); void notice.refetch(); });
  // The notice of the change takes the id of the group's new version, so the page can read it back.
  const set = (state: "human" | "paused" | "active" | "trial", note: string, message: string, after: string) => {
    setDone(null);
    void update.submit(version => ({ type: "message.group.update", groupId: group.id, expectedVersion: Number(version), state, note }),
      result => tell(message, after, noticeId(group.id, result.version ?? group.version + 1, 0)));
  };
  const handBack = group.trialUntil && group.trialUntil >= dayKey(now) ? "trial" : "active";
  const sentence = flagSentence(reading, now, context.principal.actorId);
  const problem = (update.outcome && !update.outcome.applied ? update.outcome.message : "") || (post.outcome && !post.outcome.applied ? post.outcome.message : "");
  const held = word === "take" || word === "pause";
  const sent = notice.data;
  const kind = sent?.kind ?? "hold";
  const status = sent ? noticeStatus(sent.record) : null;
  // Never read: whether a notice is owed is not known, on a held group or a handed back one.
  const notRead = notice.isError && sent === undefined;
  // What the assistant has had. Once a hand-back has reached it there is nothing left to say; a takeover or a pause says it as long as it lasts.
  const noticeLine = (held || notRead || (kind === "back" && status !== "delivered")) && <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-small" role="status"
    data-group-notice={post.busy ? "sending" : status ?? (notRead ? "unread" : "reading")}>
    <span className={cn(status === "delivered" || status === "waiting" || (status === null && !notRead) ? "text-text-secondary" : "text-warning")}>
      {post.busy ? "正在发通知…" : status ? noticeWords[kind][status] : notRead ? held ? "通知送没送到，这次没读到。" : "发给群助手的通知这次没读到。" : "正在查通知送到没有…"}
      {status === "waiting" && sent?.record?.message.blockedReason ? `卡在：${sent.record.message.blockedReason}` : ""}</span>
    {!post.busy && notRead && <Button variant="link" size="inline" onClick={() => void notice.refetch()}>重读</Button>}
    {!post.busy && sent && status && canSendAgain(status) && canDecide && <Button size="compact" disabled={busy}
      onClick={() => { setDone(null); tell(kind === "back" ? told.back : group.state === "paused" ? told.pause : told.take, "", noticeId(group.id, group.version, sent.next)); }}>再送一次</Button>}
  </p>;

  return <div className="flex min-w-0 flex-col gap-2" data-group-session={group.label}>
    <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-secondary">
      <ChannelMark provider={group.provider} kind={group.conversationKind} />
      <AudienceChip audience={group.audience} />
      <span>本群负责人 <span className="text-foreground">{ownerText(group.ownerActorId, context.principal.actorId)}</span></span>
      <span>群 <a className={pageLink} href={rosterHref(context.projectId)}>{group.label}</a></span>
      {word !== "on" && word !== "you" && <GroupState word={word} />}
    </p>
    {word === "you" && <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3" data-group-waiting="">
      <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-2"><GroupState word="you" /><span className="text-small font-semibold text-foreground">{sentence.lead}</span></p>
      <p className="m-0 text-small text-text-secondary">这条提醒只到本群负责人，不经统筹；群里有人回了，它就自己消失。</p>
      {canDecide ? <div className="flex flex-wrap gap-2">
        <Button size="compact" variant="primary" disabled={busy} onClick={() => set("human", "我来回：接管这个群", told.take, "已接管，回完点交还。")}>我来回：接管这个群</Button>
        <Button size="compact" disabled={busy} onClick={() => { setDone(null); tell(told.retry(minutesText(reading.waitedMs ?? 0)), "已经再叫了它一次。"); }}>让它再试一次</Button>
        <Button size="compact" disabled={busy} onClick={() => set("paused", "先停这个群", told.pause, "已先停，交还后恢复。")}>先停这个群</Button>
      </div> : <p className="m-0 text-caption text-muted-foreground">本群负责人或分工来决定。</p>}
    </div>}
    {held && <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-sunken px-4 py-3" data-group-held={word}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-small text-foreground">{word === "take" ? `${group.changedBy === context.principal.actorId ? "你" : group.changedBy} ${clock(group.updatedAt, now)} 接过去了，还没交还。` : `${clock(group.updatedAt, now)} 先停了${group.stateNote ? `：${group.stateNote}` : ""}。`}</span>
        {noticeLine}
      </div>
      {canDecide && <Button size="compact" disabled={busy} onClick={() => set(handBack, "交还给群助手", told.back, "已交还。")}>交还给群助手</Button>}
    </div>}
    {!held && noticeLine}
    {word === "stop" && <p className="m-0 rounded-lg border border-destructive/40 bg-danger-soft px-4 py-3 text-small text-text-secondary" data-group-stopped="">
      <span className="font-medium text-destructive">停住了：</span>{reading.stopped}。{sentence.rest}</p>}
    {problem && <p className="m-0 text-caption text-destructive" role="alert">{problem}</p>}
    {(update.unconfirmed || post.unconfirmed) && <Button variant="link" size="inline" className="w-fit" onClick={() => void (update.unconfirmed ? update.readBack() : post.readBack())}>核对原操作</Button>}
    {done && <p className="m-0 text-caption text-text-secondary" role="status">{done}</p>}
  </div>;
}

const railCard = "flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-raised p-3.5 shadow-card";
const railRow = "flex min-w-0 items-baseline justify-between gap-3 border-t border-border pt-2 text-small first:border-t-0 first:pt-0";

/** The right column's 这个群: today's health, where its messages come from, what it may do. */
export function GroupSessionRail({ context, sessionId }: { context: MutationContext; sessionId: string | null }) {
  const { reading } = useGroupOf(context.projectId, sessionId);
  if (!reading) return null;
  const { group } = reading;
  const health = group.health;
  const now = Date.now();
  const doorbell = group.wake === "doorbell";
  const counted = health && reading.today;
  const slowest = reading.waitedMs !== null && (health?.slowestReplyMinutes ?? 0) * 60_000 < reading.waitedMs ? `${minutesText(reading.waitedMs)}，还没回` : health?.slowestReplyMinutes != null ? `${health.slowestReplyMinutes} 分钟` : "—";
  const row = (label: string, value: React.ReactNode, warn = false) => <div className={railRow}><span className="text-muted-foreground">{label}</span>
    <span className={cn("min-w-0 text-right [overflow-wrap:anywhere]", warn ? "text-warning" : "text-text-secondary")}>{value}</span></div>;
  return <div className="flex min-w-0 flex-col gap-3" data-group-rail={group.label}>
    <section className={railCard} aria-label="今天的健康">
      <h3 className="m-0 text-label font-semibold text-text-secondary">{counted || !health ? "今天的健康" : `${monthDay(health.day)} 的健康（今天还没报）`}</h3>
      {health && <div className="flex items-center gap-3"><Meter thin percent={health.customerMessages ? Math.min(100, health.replied / health.customerMessages * 100) : 100}
        label={`回了 ${health.replied} / ${health.customerMessages}`} className="w-28 shrink-0" /><span className="text-caption text-text-secondary tabular-nums">回了 {health.replied} / {health.customerMessages}</span></div>}
      <div className="flex flex-col gap-2">
        {row("响应时限", `${group.replyLimitMinutes} 分钟`)}
        {row("最慢一条", slowest, reading.word === "you")}
        {row("没回", health ? `${health.unanswered} 条` : "—", !!health?.unanswered)}
        {row("上次回复", clock(health?.lastReplyAt, now))}
        {row("上报", group.healthReportedAt ? `${doorbell ? "门铃" : "连接器"} ${clock(group.healthReportedAt, now)}` : "还没报过", !group.healthReportedAt)}
      </div>
    </section>
    <section className={railCard} aria-label="消息从哪来">
      <h3 className="m-0 text-label font-semibold text-text-secondary">消息从哪来</h3>
      <div className="flex flex-col gap-2">
        {row("渠道", <ChannelMark provider={group.provider} kind={group.conversationKind} />)}
        {group.connectionLabel && row("连接", group.connectionLabel)}
        {row("群", group.label)}
        {row("怎么叫醒", doorbell ? "门铃：有新消息就排一条给它" : "连接器：消息直接进会话")}
      </div>
    </section>
    <section className={railCard} aria-label="它能动什么">
      <h3 className="m-0 text-label font-semibold text-text-secondary">它能动什么</h3>
      <div className="flex flex-col gap-2">
        {row("微信", doorbell ? "用操作者的通道读写，能看到所有群" : "只读写本群")}
        {row("要拍板的事", `发给本群负责人 ${ownerText(group.ownerActorId, context.principal.actorId)}`)}
      </div>
    </section>
  </div>;
}
