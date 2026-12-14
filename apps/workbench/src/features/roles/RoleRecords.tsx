// The records a duty keeps for a review or an incident, read on request: every revision with its reason, trial reviews,
// handoffs and bindings (一项职责 → 可以查的 → 历次修订). The duty page itself is RoleDutyPage.
import { useState, type ReactNode } from "react";
import type { RoleHandoff, RoleRecord, RoleRevision, RoleSessionBinding, RoleTrialReview } from "@evoloop/contracts/roles";
import { Button, Notice } from "@evoloop/ui";
import { ActionForm, type MutationContext } from "../../shared/ActionForm";
import { actorRow, actorText } from "../../shared/actorPresentation";
import { failureOf, type Failure } from "../../shared/errorPresentation";
import { roleClient } from "../../shared/roleClient";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { PageSection, mutedText } from "../../shared/ui/PageParts";
import { SessionName, useRoleName } from "../../shared/ui/RecordName";
import { href } from "../../shared/ui/shared";
import { nameOnly, nameText } from "../../shared/workPresentation";
import { SourceRef, SourceRefs, TaskLink } from "./SourceRef";
import { ackHandoffForm } from "./roleForms";
import { handoffText, reviewDecisionText, revisionReasonText, roleIdPattern, roleStateText } from "./rolePresentation";

export const stamp = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "—";

type History = { revisions: RoleRevision[]; reviews: RoleTrialReview[]; handoffs: RoleHandoff[]; bindings: RoleSessionBinding[]; version: number };

/** Revisions, trial reviews, handoffs and bindings are read on request: four reads per Role are not needed to decide. */
export function RoleHistory({ context, role, roleTitle }: { context: MutationContext; role: RoleRecord; roleTitle(id: string): string | undefined }) {
  const who = (actorId: string) => actorText(actorId, context.principal.actorId);
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const current = history?.version === role.version ? history : null;
  async function read() {
    setBusy(true); setError(null);
    try {
      const client = roleClient("", context.projectId);
      const [revisions, reviews, handoffs, bindings] = await Promise.all([client.revisions(role.id), client.reviews(role.id), client.handoffs(role.id), client.bindings(role.id)]);
      if (![revisions, reviews, handoffs, bindings].every(Array.isArray)) throw new Error("历史响应不完整");
      setHistory({ revisions, reviews, handoffs, bindings, version: role.version });
    } catch (cause) { setError(failureOf(cause)); } finally { setBusy(false); }
  }
  const block = (title: string, empty: string, items: ReactNode[]) => <div className="flex flex-col gap-2">
    <h3 className="text-small font-semibold text-foreground">{title}</h3>
    {items.length ? <ul className="flex flex-col gap-2">{items}</ul> : <p className="text-small text-text-secondary">{empty}</p>}
  </div>;
  // `actorId`: who recorded it; an opaque identifier is said in words and kept under 完整标识.
  const row = (key: string, title: ReactNode, body: ReactNode, meta: string, actorId?: string) => <li key={key} className="flex min-w-0 flex-col gap-0.5">
    <span className="text-small font-medium text-foreground">{title}</span>{body}<span className={mutedText}>{meta}</span>
    {actorId && <FullIdentifiers summary="记录者的完整标识" rows={[actorRow("记录者", actorId, context.principal.actorId)]} />}</li>;
  return <PageSection title="修订与交接历史" action={<Button size="compact" variant="ghost" disabled={busy} onClick={() => void read()}>
    {busy ? "读取中…" : current ? "重新读取历史" : "阅读修订与交接历史"}</Button>}>
    {error && <Notice tone="error" title="历史未读回">{error.text}<ErrorDetails failure={error} /></Notice>}
    {!current && !error && <p className="text-small text-text-secondary">{history ? "职责已有新版本，历史需要重新读取。" : "修订、试行回看、交接与绑定按需读取。"}</p>}
    {current && <div className="flex flex-col gap-5">
      {block("修订", "没有修订记录。", current.revisions.map(item => row(item.id, `第 ${item.version} 版 · ${roleStateText[item.state]}`,
        <RevisionReason reason={item.reason} />, `${who(item.actorId)} · ${stamp(item.createdAtUtc)}`, item.actorId)))}
      {block("试行回看", "尚无回看；到期不会自动确认职责。", current.reviews.map(item => row(item.id, reviewDecisionText(item.decision), <>
        <span className="whitespace-pre-wrap break-words text-small text-text-secondary">效果：{item.effectEvidence}</span>
        <span className="text-caption text-text-secondary">效果来源：<SourceRefs projectId={context.projectId} refs={item.effectEvidenceRefs} /></span>
        <span className="whitespace-pre-wrap break-words text-small text-text-secondary">成本：{item.costEvidence}</span>
        <span className="text-caption text-text-secondary">成本来源：<SourceRefs projectId={context.projectId} refs={item.costEvidenceRefs} /></span>
        <span className="whitespace-pre-wrap break-words text-small text-text-secondary">基线对比：{item.baselineComparison}</span>
      </>, `${who(item.actorId)} · ${stamp(item.createdAtUtc)}`, item.actorId)))}
      {block("交接", "尚无已登记交接事项。关闭前仍需核对未完任务、知识和在途智能体。", current.handoffs.map(item => row(item.id, handoffText(item), <>
        <span className="break-all text-small text-text-secondary">{item.kind === "task" && roleIdPattern.test(item.sourceRef)
          ? <TaskLink projectId={context.projectId} taskId={item.sourceRef} /> : <SourceRef projectId={context.projectId} sourceRef={item.sourceRef} />}
          {" → "}<a href={`${href(context.projectId, "roles")}?role=${encodeURIComponent(item.targetRoleId)}`} className="text-primary hover:underline">
            <RoleLabel projectId={context.projectId} roleId={item.targetRoleId} kind="接收职责" known={roleTitle(item.targetRoleId)} /></a></span>
        <FullIdentifiers rows={[{ label: "交接事项", value: item.id }, { label: "接收职责", value: item.targetRoleId }]} />
        {item.state === "prepared" && <ActionForm context={{ ...context, draftScope: `role:${role.id}:handoff:${item.id}` }}
          requiredPermissions={["management"]} {...ackHandoffForm(role, item)} />}
      </>, `登记于 ${stamp(item.preparedAtUtc)}${item.acknowledgedAtUtc ? ` · 确认于 ${stamp(item.acknowledgedAtUtc)}` : ""}`)))}
      {block("承载绑定", "尚无已确认绑定的受管智能体。", current.bindings.map(item => row(item.id,
        <a href={`${href(context.projectId, "runtime")}?session=${encodeURIComponent(item.sessionId)}`} className="text-primary hover:underline">
          <SessionName projectId={context.projectId} sessionKey={`owned:${item.sessionId}`} kind="受管智能体" /></a>,
        <>{item.note ? <span className="text-small text-text-secondary">{item.note}</span> : null}
          <FullIdentifiers rows={[{ label: "受管智能体", value: item.sessionId }, { label: "绑定", value: item.id }]} /></>,
        `${who(item.actorId)} · ${stamp(item.createdAtUtc)}`, item.actorId)))}
    </div>}
  </PageSection>;
}

/**
 * A role by its title: the one already listed (`known`), else read by its identifier; until then the shared wording
 * (职责（名称待读取）, 未找到, 名称暂不可读). With `kind` the title follows it (“接收职责 · 开发职责”).
 */
function RoleLabel({ projectId, roleId, known, kind }: { projectId: string; roleId: string; known?: string | undefined; kind?: string }) {
  const read = useRoleName(projectId, known ? null : roleId);
  const name = known ? { state: "named" as const, name: known } : read;
  return <>{kind ? nameText(kind, name) : nameOnly("职责", name)}</>;
}

/** A revision's reason: service sentences in words, a person's text as written, anything unrecognised under 完整标识. */
function RevisionReason({ reason }: { reason: string }) {
  const shown = revisionReasonText(reason);
  return <>
    <span className="whitespace-pre-wrap break-words text-small text-text-secondary">{shown.text}</span>
    {shown.raw && <details className="text-caption text-muted-foreground"><summary className="cursor-pointer">完整标识</summary><code className="break-all font-mono">{shown.raw}</code></details>}
  </>;
}
