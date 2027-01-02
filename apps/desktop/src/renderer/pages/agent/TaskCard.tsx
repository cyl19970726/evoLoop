/** A Task the chat is about (canvas board Agent): what it is and how far it has got. A line with nothing behind it is not drawn. */
import type { ReactNode } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import { useResource, useZone } from "../../data/hooks";
import { readTime } from "../../../shared/day";
import type { TaskPlace } from "../../../shared/goal-map";
import { roundMark } from "../goals/look";
import { useStands } from "../goals/useStands";
import "../goals/goals.css";
import { taskFacts, type TaskStep } from "../task";
import { standingOf } from "../task/model";
import { useChatActions } from "./context";
import type { Row } from "./rows";
import { nameOf } from "../../../shared/team";

/** The mark 目标与任务 gives the place; grey while the map has not said. */
export const placeDot = (place: TaskPlace | null): string => place ? `border ${roundMark[place]}` : "bg-idle";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div className="flex items-baseline gap-3"><dt className="w-14 flex-none text-muted-foreground">{name}</dt><dd className="min-w-0 flex-1">{children}</dd></div>;
}

export function TaskCard({ row }: { row: Extract<Row, { kind: "task" }> }) {
  const { memberOfRole, openMember, openTask, agentId } = useChatActions();
  const { data } = useResource("task", row.taskId), map = useStands(useResource("goalMap").data);
  const team = useResource("team").data?.members, file = useResource("teamFile").data;
  if (!data) return null;
  // A map from before the Task's latest record says nothing of where it stands now, as on its page.
  const facts = taskFacts(data, standingOf(map, data)), member = memberOfRole(data.task.owner);
  const owner = member?.name ?? nameOf(data.task.owner, team ?? [], file) ?? (uuid.test(data.task.owner) ? null : data.task.owner);
  const request = data.completion?.pullRequest, open = openTask(row.taskId);
  return (
    <section aria-label={`任务：${data.task.title}`} className="appear my-2.5 grid overflow-hidden rounded-lg border border-border bg-card min-[1100px]:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-3 p-4">
        <h3 className="select-text font-semibold">
          {open ? <button type="button" onClick={open} className="flex max-w-full items-center gap-1 rounded-md text-left underline-offset-4 hover:underline">
            <span className="min-w-0">{data.task.title}</span><ChevronRight size={16} aria-hidden="true" className="flex-none text-muted-foreground" /></button> : data.task.title}
        </h3>
        <dl className="flex flex-col gap-2 text-small">
          <Fact name="状态"><span className="flex items-center gap-2"><span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${placeDot(facts.status.place)}`} />{facts.status.words}</span></Fact>
          {owner && <Fact name="负责">{owner}</Fact>}
          {row.added !== null && (row.files !== null || !!row.added || !!row.removed) && <Fact name="改动">{row.files !== null && <span className="mr-3">{row.files} 个文件</span>}{!!row.added && <span className="text-(--role-green)">+{row.added}</span>} {!!row.removed && <span className="text-destructive">−{row.removed}</span>}</Fact>}
          {!!request && <Fact name="合并请求">#{request}</Fact>}
          {facts.check && <Fact name="检查"><span className={facts.check === "通过" ? "" : "text-destructive"}>{facts.check}</span></Fact>}
        </dl>
        {member && member.id !== agentId && <button type="button" onClick={() => openMember(member.id)} className="mt-1 flex h-8 w-fit items-center rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected">去聊天</button>}
      </div>
      {facts.steps.length > 0 && <div className="min-w-0 border-t border-border p-4 min-[1100px]:border-l min-[1100px]:border-t-0">
        <h4 className="mb-2 font-semibold">进度</h4>
        <ol className="flex flex-col">{facts.steps.map(step => <StepLine key={step.name} step={step} at={placeDot(facts.status.place)} />)}</ol>
      </div>}
    </section>
  );
}

const stepWords: Record<TaskStep["state"], string> = { done: "完成", now: "进行中", bad: "没过", ahead: "还没到" };
/** `at`: the dot of where the Task stands, which the step it is at is drawn with. */
function StepLine({ step, at }: { step: TaskStep; at: string }) {
  const zone = useZone();
  return (
    <li className="flex h-8 items-center gap-2.5 text-small">
      <span aria-hidden="true" className="flex w-4 flex-none justify-center">
        {step.state === "done" ? <Check size={16} className="text-(--role-green)" /> : step.state === "bad" ? <X size={16} className="text-destructive" />
          : <span className={`size-[7px] rounded-full ${step.state === "now" ? at : "bg-idle"}`} />}
      </span>
      <span className="sr-only">{stepWords[step.state]}：</span>
      <span className={`min-w-0 flex-1 truncate ${step.state === "ahead" ? "text-text-secondary" : ""}`}>{step.name}</span>
      {step.at && <time dateTime={step.at} className="flex-none text-caption text-muted-foreground">{readTime(step.at, zone)}</time>}
    </li>
  );
}
