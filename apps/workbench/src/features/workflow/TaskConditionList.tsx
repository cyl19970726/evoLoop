import { Check, CircleAlert, Minus } from "lucide-react";
import type { ConditionReview } from "@evoloop/contracts";
import { cn } from "@evoloop/ui";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { TaskProse } from "./TaskProse";
import { useBriefFormatter } from "./TaskActor";

const marks = {
  passed: { label: "过了", icon: Check, style: "bg-[var(--role-teal)]/15 text-[var(--role-teal)]" },
  failed: { label: "没过", icon: CircleAlert, style: "bg-warning-soft text-warning" },
  notChecked: { label: "还没核", icon: Minus, style: "bg-muted text-muted-foreground" },
};

export function TaskConditionList({ projectId, identity, conditions, results, actors, recordedNumbers = false, statusFirst = false }: {
  projectId: string;
  identity: string;
  conditions: readonly string[];
  results?: readonly (ConditionReview["results"][number] | undefined)[] | undefined;
  recordedNumbers?: boolean;
  statusFirst?: boolean;
  actors?: string[] | undefined;
}) {
  const formatText = useBriefFormatter(projectId, actors);
  return <ol className="m-0 list-decimal pl-6 marker:tabular-nums marker:text-muted-foreground" data-condition-count={conditions.length}>
    {conditions.map((condition, index) => {
      const result = results?.[index];
      const mark = result ? marks[result.result] : null;
      const Icon = mark?.icon;
      const number = recordedNumbers ? result?.number ?? index + 1 : index + 1;
      const status = mark && <p className="m-0 min-w-0 text-caption text-text-secondary [overflow-wrap:anywhere]">
        {mark.label}{result?.result === "failed" && <> · <TaskProse projectId={projectId} text={result.reason} /></>}
      </p>;
      return <li key={index} value={recordedNumbers ? number : undefined} className="my-1.5 pl-1" data-condition-number={number} data-condition-result={result?.result}>
        <div className="flex items-start gap-2">
          {mark && Icon && <span className={cn("mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center rounded-sm", mark.style)}>
            <Icon size={13} aria-hidden="true" />
          </span>}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            {statusFirst && status}
            <MarkdownBody readableIds formatText={formatText} source={condition} identity={`${identity}-${index + 1}`}
              projectId={projectId} topHeading={3} refLinks className="max-w-full text-small leading-(--leading-body) [&>div>p]:my-0" />
            {!statusFirst && status}
          </div>
        </div>
      </li>;
    })}
  </ol>;
}
