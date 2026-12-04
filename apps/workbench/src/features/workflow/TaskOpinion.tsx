import { useId, useState } from "react";
import { hasPermission, taskOpinionReason, type TaskDetail, type taskOpinionPrompt } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { preconditionText } from "@evoloop/contracts/acceptance-convention";
import { parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import { CommandForm, commandDrafts, draftKeyFor, type MutationContext } from "../../shared/command";
import { deliveryTarget } from "../../shared/deliveryPresentation";
import { taskSectionHref } from "../../shared/taskNavigation";
import { RoleName } from "../../shared/ui/RecordName";
import { date } from "../../shared/ui/shared";
import { DocumentLink } from "./DocumentLink";

function opinionArtifact(delivery: NonNullable<TaskDetail["deliveries"]>[number]) {
  try {
    const artifact = parseArtifactReference(delivery.artifactRef, delivery.artifactRevision, delivery.projectId);
    if (artifact.kind === "file") return null;
    if (artifact.kind === "web" && !new URL(artifact.artifactRef).pathname.split("/").includes(artifact.revisionId)) return null;
    return deliveryTarget({ ...delivery, artifactRef: artifact.artifactRef }, delivery.projectId);
  } catch {
    return null;
  }
}

export function TaskOpinion({ context, detail, prompt, leader, historical, readBlock, onReread }: {
  context: MutationContext;
  detail: TaskDetail;
  prompt: ReturnType<typeof taskOpinionPrompt>;
  leader: LeaderWorkTask | null;
  historical: boolean;
  readBlock: string;
  onReread(): void;
}) {
  const titleId = useId();
  const [appliedObservationId, setAppliedObservationId] = useState<string>();
  const { task, revision, proposal } = detail;
  const { actorId, identityKind } = context.principal;
  const latest = detail.deliveries?.at(-1);
  const current = latest?.taskRevisionId === revision.id && revision.id === task.currentRevisionId ? latest : undefined;
  const target = current && current.projectId === context.projectId && current.taskId === task.id ? opinionArtifact(current) : null;
  const answer = !historical && current && identityKind === "human" && (detail.observations ?? []).filter(item =>
    item.deliveryId === current.id && item.observerKind === "human" && item.observer === actorId && item.actorId === actorId && item.result === "used").at(-1);
  const precondition = proposal?.acceptancePrecondition;
  let note = "";
  if (historical) note = "这里是当前任务的问题。要给意见，请先返回当前任务。";
  else if (answer) note = "本次成果已收到你的意见。";
  else if (task.state === "done" || task.state === "cancelled") note = "任务已结束，无需再提交意见。";
  else if (proposal?.acceptanceMode !== "human_required" || !proposal.consumer) note = "任务尚未指定哪位使用者回答。";
  else if (identityKind !== "human" || proposal.consumer !== actorId) note = "此问题由任务指定的使用者本人回答。";
  else if (!hasPermission(context.principal, context.projectId, "task")) note = "当前账号只有查看权限。";
  else if (task.state !== "in_progress" || !current) note = "等当前修订有了成果，就可以给意见。";
  else if (!target?.href) note = "成果的固定版本暂不可打开，请交付者提供可打开的入口。";
  else if (precondition && precondition !== "none" && (leader?.delivery?.deliveryId !== current.id || !leader.acceptanceConvention?.preconditionMark))
    note = leader?.delivery?.deliveryId === current.id
      ? "验收前置尚未满足，等待" + preconditionText[precondition] + "并标记后再给意见。"
      : "正在核对这份成果是否已具备给意见的条件。";
  else if (!prompt) note = readBlock || "还没有写清要你回答的问题，等待负责人补充";
  const canWrite = !!prompt && !note && current;
  const waitingForRecord = !!appliedObservationId && !detail.observations?.some(item => item.id === appliedObservationId);
  return <section aria-labelledby={titleId} data-task-opinion="" className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-4 [overflow-wrap:anywhere]">
    <h2 id={titleId} className="text-small font-semibold text-foreground">这次要你决定什么</h2>
    {prompt && <>
      <p className="text-label text-text-secondary">{prompt.context}</p>
      <p className="text-small font-medium text-foreground">{prompt.question}</p>
    </>}
    {!historical && target?.href && (target.kind === "document"
      ? <DocumentLink projectId={context.projectId} taskId={task.id} documentId={target.documentId} revisionId={target.revisionId}
        title="本次成果" relation="给意见 · 本次交付的固定修订" className="w-fit max-w-full text-label font-medium">打开这次的固定成果</DocumentLink>
      : <a className="w-fit max-w-full text-label font-medium text-primary hover:underline" href={target.href}>打开这次的固定成果</a>)}
    {note && <div role="status" className="text-caption text-text-secondary">
      <p>{note}</p>
      {!prompt && !readBlock && <p className="mt-1">负责补充问题的职责 <RoleName projectId={context.projectId} roleId={task.owner} /></p>}
    </div>}
    {answer && current && <div className="flex min-w-0 flex-col gap-1">
      <p className="whitespace-pre-wrap text-label text-foreground" data-task-opinion-answer={answer.id}>{answer.evidence}</p>
      <a className="w-fit text-caption text-primary hover:underline" href={taskSectionHref(task.projectId, task.id, { tab: "delivery" }) + "&" +
        new URLSearchParams({ delivery: current.id, observation: answer.id })}>查看本人意见记录 · {date(answer.createdAt)}</a>
    </div>}
    {canWrite && <CommandForm context={context} permission="task" surface="plain" className="gap-2" submitLabel="提交意见" copyable
      paused={readBlock || (waitingForRecord ? "意见已保存，正在读回记录。" : undefined)}
      baseline={{ taskVersion: task.version, revisionId: revision.id, deliveryId: current.id }}
      options={{ onStale: onReread, draft: { store: commandDrafts, key: draftKeyFor(context, task.id, "task-opinion") } }}
      onApplied={result => { setAppliedObservationId(result.revisionId); onReread(); }}
      fields={[{ name: "opinion", label: "给意见", kind: "textarea", rows: 2, maxLength: 4000,
        hint: "提交的是读完这份成果后的意见。采纳与实施由后续决定。" }]}
      build={(values, seen) => ({
        type: "observation.record", taskId: task.id, deliveryId: seen.deliveryId,
        opinionBaseline: { expectedVersion: seen.taskVersion, taskRevisionId: seen.revisionId },
        observer: actorId, observerKind: "human", result: "used", evidence: values.opinion, reason: taskOpinionReason,
      })} />}
  </section>;
}
