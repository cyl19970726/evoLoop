import { Fragment } from "react";
import { CheckSquare, FileText } from "lucide-react";
import { cn } from "@evoloop/ui";
import type { JumpTitleMatch } from "@evoloop/contracts/object-jump";
import { kindText } from "../documents/documentPresentation";
import { dayKeyOf, shortDate } from "../../shared/dayTime";
import { taskStateStatus } from "../../shared/taskStatus";

function Highlight({ title, query }: { title: string; query: string }) {
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return <>{title.split(new RegExp(`(${pattern})`, "giu")).map((part, i) => i % 2
    ? <mark key={i} className="bg-warning-soft text-foreground">{part}</mark> : <Fragment key={i}>{part}</Fragment>)}</>;
}

function detail(hit: JumpTitleMatch) {
  if (hit.kind === "document") return `${kindText(hit.documentKind)} · ${hit.published ? "已发布" : "未发布"}`;
  if (hit.state !== "done") return taskStateStatus[hit.state].label;
  return hit.closedAt ? `已关闭 · ${shortDate(dayKeyOf(new Date(hit.closedAt)))}` : "已关闭";
}

export function JumpTitleGroup({ kind, matches, total, offset, active, listId, query, select, go }: {
  kind: JumpTitleMatch["kind"]; matches: JumpTitleMatch[]; total: number; offset: number; active: number; listId: string;
  query: string; select: (index: number) => void; go: (match: JumpTitleMatch) => void;
}) {
  if (!total) return null;
  const label = kind === "task" ? "任务" : "文档";
  const Icon = kind === "task" ? CheckSquare : FileText;
  return <div role="group" aria-label={label}>
    <div className="px-3 pt-2 pb-1 text-caption font-semibold text-muted-foreground">{label} · {total}</div>
    {matches.map((hit, i) => {
      const index = offset + i;
      return <div key={hit.id} id={`${listId}-option-${index}`} role="option" aria-selected={active === index}
        onMouseMove={() => select(index)} onClick={() => go(hit)}
        className={cn("flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-3", active === index && "bg-accent")}>
        <Icon size={15} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        <span title={hit.title} className="min-w-0 flex-1 truncate text-small font-medium"><Highlight title={hit.title} query={query} /></span>
        <span className="shrink-0 text-caption text-muted-foreground">{detail(hit)}</span>
      </div>;
    })}
    {total > matches.length && <p className="m-0 px-3 py-1 text-caption text-muted-foreground">还有 {total - matches.length} 项{label}，继续输入可缩小范围</p>}
  </div>;
}
