import { useEffect, useId, useRef, useState } from "react";
import { hasPermission, taskOpinionReason, type TaskDetail, type taskOpinionPrompt } from "@evoloop/contracts";
import { Button } from "@evoloop/ui";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { preconditionText } from "@evoloop/contracts/acceptance-convention";
import { parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import { actorText } from "../../shared/actorPresentation";
import { CommandForm, commandDrafts, draftKeyFor, type MutationContext } from "../../shared/command";
import { deliveryTarget } from "../../shared/deliveryPresentation";
import { taskSectionHref } from "../../shared/taskNavigation";
import { ResponsibleName, RoleName } from "../../shared/ui/RecordName";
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
  const [expanded, setExpanded] = useState(false);
  const editorId = useId();
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (expanded) editor.current?.querySelector("textarea")?.focus();
  }, [expanded]);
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
  else if (task.state === "in_progress" && (leader?.phase === "blocked" || leader?.phase === "rework")) note = "等待当前阻碍处理后再给意见。";
  else if (proposal?.acceptanceMode !== "human_required" || !proposal.consumer) note = "任务尚未指定哪位使用者回答。";
  else if (task.state !== "in_progress" || !current || leader?.reader?.kind === "waiting-delivery") note = "等当前修订有了成果，就可以给意见。";
  else if (current.technicalResult !== "passed") note = "等交付通过技术检查后再给意见。";
  else if (!target?.href) note = "成果的固定版本暂不可打开，请交付者提供可打开的入口。";
  else if (precondition && precondition !== "none" && (leader?.delivery?.deliveryId !== current.id || !leader.acceptanceConvention?.preconditionMark))
    note = leader?.delivery?.deliveryId === current.id
      ? "验收前置尚未满足，等待" + preconditionText[precondition] + "并标记后再给意见。"
      : "正在核对这份成果是否已具备给意见的条件。";
  else if (!prompt) note = "还没有写清要你回答的问题，等待负责人补充";
  else if (leader?.reader?.kind === "answered") note = "已经收到指定使用者的意见。";
  else if (identityKind !== "human" || proposal.consumer !== actorId) note = "等 " + actorText(proposal.consumer) + " 给意见。";
  else if (!hasPermission(context.principal, context.projectId, "task")) note = "当前账号只有查看权限。";
  const canWrite = !!prompt && !note && current;
  const waitingForRecord = !!appliedObservationId && !detail.observations?.some(item => item.id === appliedObservationId);
  return <section aria-label="这次要你决定什么" data-task-opinion="" className="flex min-w-0 flex-col gap-1.5 [overflow-wrap:anywhere]">
    <h2 className="text-body font-semibold text-foreground">{answer ? "已收到你的意见" :
      prompt ? prompt.question : "还没有写清要你回答的问题，等待负责人补充"}</h2>
    {prompt && !answer && <p className="text-label text-text-secondary">{prompt.context}</p>}
    {canWrite && !readBlock && !waitingForRecord && <p className="text-label text-text-secondary">轮到你给意见</p>}
    {!historical && target?.href && (target.kind === "document"
      ? <DocumentLink projectId={context.projectId} taskId={task.id} documentId={target.documentId} revisionId={target.revisionId}
        title="本次成果" relation="给意见 · 本次交付的固定修订" className="w-fit max-w-full text-label font-medium">打开这次的固定成果</DocumentLink>
      : <a className="w-fit max-w-full text-label font-medium text-primary hover:underline" href={target.href}>打开这次的固定成果</a>)}
    {prompt && !answer && (readBlock || note) && <p role="status" className="text-label text-text-secondary">{historical ? note : readBlock || note}</p>}
    {prompt && !answer && !historical && (leader?.reader?.kind === "answered" || leader?.reader?.kind === "waiting-delivery" ||
      leader?.reader?.kind === "waiting-precondition" || leader?.phase === "blocked" || leader?.phase === "rework") &&
      <p className="text-label text-text-secondary">下一责任 · {leader && <ResponsibleName projectId={context.projectId} item={leader} />}</p>}
    {!prompt && <p className="text-label text-text-secondary">
      补问题 · <RoleName projectId={context.projectId} roleId={task.owner} />
    </p>}
    {answer && current && <div className="flex min-w-0 flex-col gap-1">
      <p className="whitespace-pre-wrap text-label text-foreground" data-task-opinion-answer={answer.id}>{answer.evidence}</p>
      <a className="w-fit text-caption text-primary hover:underline" href={taskSectionHref(task.projectId, task.id, { tab: "delivery" }) + "&" +
        new URLSearchParams({ delivery: current.id, observation: answer.id })}>查看本人意见记录 · {date(answer.createdAt)}</a>
    </div>}
    {answer && <p className="text-label text-text-secondary">接下来 · <RoleName projectId={context.projectId} roleId={task.owner} />处理这份意见</p>}
    {prompt && !answer && !historical && !note && <p className="text-label text-text-secondary">收到意见后 · <RoleName projectId={context.projectId} roleId={task.owner} />接手</p>}
    {canWrite && <Button className="mt-1 self-start" variant={expanded ? "secondary" : "primary"} disabled={!!readBlock && !expanded}
      aria-expanded={expanded} aria-controls={editorId} onClick={() => setExpanded(value => !value)}>
      {expanded ? "收起意见" : "给意见"}
    </Button>}
    <div id={editorId} ref={editor} hidden={!canWrite || !expanded}>{canWrite && expanded && <CommandForm context={context} permission="task" surface="plain" className="gap-2" submitLabel="提交意见" copyable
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
      })} />}</div>
  </section>;
}
