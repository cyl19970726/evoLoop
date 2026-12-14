import { hasPermission, type TaskDetail } from "@evoloop/contracts";
import type { MutationContext } from "../../shared/ActionForm";
import { CommandForm } from "../../shared/command";
import { date } from "../../shared/ui/shared";
import { TaskActor } from "./TaskActor";
import { personalStatus, personalWork } from "./taskExperience";

export function PersonalHandoff({ context, detail, block }: { context: MutationContext; detail: TaskDetail; block: string }) {
  const { personalHandoff: record, task } = detail;
  if (!record) return null;
  const { projectId, principal } = context;
  const live = personalWork({ personalHandoff: record, taskState: task.state, currentRevisionId: task.currentRevisionId });
  const mine = live && principal.actorId === record.recipientActorId;
  const primary = record.state === "assigned" ? { value: "accept", label: "确认接手" } : { value: "submit", label: "提交证据" };
  const actor = (id: string) => <TaskActor projectId={projectId} actor={id} me={principal.actorId} />;
  return <section aria-label="个人交接" tabIndex={-1} data-personal-handoff={record.state} className="min-w-0 scroll-mt-16 space-y-2 rounded-lg border border-border bg-panel px-5 py-4 [overflow-wrap:anywhere]">
    <h2 className="m-0 text-label font-semibold">个人交接 · {actor(record.assignedBy)} 交给 {actor(record.recipientActorId)}</h2>
    <p className="m-0 text-label text-text-secondary">{date(record.at)} · {record.taskRevisionId !== task.currentRevisionId && "旧版 · "}{personalStatus(record.state)}</p>
    <details className="text-label">
      <summary className="w-fit cursor-pointer text-primary">{record.state === "submitted" ? "查看提交的证据" : "查看交接说明"}</summary>
      <p className="mt-2 whitespace-pre-wrap">{record.note}</p>
    </details>
    {mine && (hasPermission(principal, projectId, "task") ?
      <CommandForm key={record.version} context={context} permission="task" surface="plain" label="回应个人交接" submitLabel={live.stale ? "退回旧版交接" : "提交回应"}
        baseline={{ taskId: task.id, handoffVersion: record.version, revisionId: task.currentRevisionId }} paused={block || undefined}
        fields={[
          ...live.stale ? [] : [{ name: "action", kind: "radio" as const, label: "本次处理", initial: primary.value,
            options: [primary, { value: "return", label: "退回补充" }] }],
          { name: "evidence", kind: "textarea", label: live.stale ? "退回原因" : record.state === "assigned" ? "接手说明或退回原因" : "结果证据或退回原因",
            rows: 2, maxLength: 4000, hint: "只填写获准共享的内容。提交证据后仍需核对业务结果。" },
        ]} build={(values, seen) => ({ type: "task.handoff.respond", taskId: seen.taskId, expectedVersion: seen.handoffVersion,
          action: live.stale ? "return" : values.action, evidence: values.evidence?.trim() })} />
      : <p className="text-label text-text-secondary">当前账号只有查看权限</p>)}
  </section>;
}
