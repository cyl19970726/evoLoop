// The chip that says how a Task came about (定时到点 / 你提的 / 会话发现 / 来源未读回, and 验收退回 in front of it when it was sent back): one
// chip for 今天, the task list and the task page, in the colours of shared/taskSource.ts.
import { Chip } from "@evoloop/ui";
import { originLabels, originTones, type OriginKind } from "../taskSource";

export function OriginChip({ kind, className, label }: { kind: OriginKind | "returned"; className?: string | undefined; label?: string | undefined }) {
  return <Chip tone={originTones[kind]} data-origin-kind={kind} className={className}>{label || originLabels[kind]}</Chip>;
}
