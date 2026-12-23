/** A Task the chat is about (canvas board Agent): what it is and how far it has got. A line with nothing behind it is not drawn. */
import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { useResource, useZone } from "../../data/hooks";
import { readTime } from "../../../shared/day";
import { taskFacts, type TaskStep, type Tone } from "../task";
import { useChatActions } from "./context";
import type { Row } from "./rows";

export const toneDot: Record<Tone, string> = { working: "bg-running", good: "bg-(--role-green)", bad: "bg-destructive", idle: "bg-idle" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div className="flex items-baseline gap-3"><dt className="w-14 flex-none text-muted-foreground">{name}</dt><dd className="min-w-0 flex-1">{children}</dd></div>;
}

export function TaskCard({ row }: { row: Extract<Row, { kind: "task" }> }) {
  const { memberOfRole, openMember } = useChatActions();
  const { data } = useResource("task", row.taskId);
  if (!data) return null;
  const facts = taskFacts(data), member = memberOfRole(data.task.owner);
  const owner = member?.name ?? (uuid.test(data.task.owner) ? null : data.task.owner);
  const request = data.completion?.pullRequest;
  return (
    <section aria-label={`任务：${data.task.title}`} className="appear my-2.5 grid overflow-hidden rounded-lg border border-border bg-card min-[1100px]:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-3 p-4">
        <h3 className="select-text font-semibold">{data.task.title}</h3>
        <dl className="flex flex-col gap-2 text-small">
          <Fact name="状态"><span className="flex items-center gap-2"><span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${toneDot[facts.status.tone]}`} />{facts.status.words}</span></Fact>
          {owner && <Fact name="负责">{owner}</Fact>}
          {row.added !== null && <Fact name="改动">{row.files !== null && <span className="mr-3">{row.files} 个文件</span>}<span className="text-(--role-green)">+{row.added}</span> <span className="text-destructive">−{row.removed}</span></Fact>}
          {!!request && <Fact name="合并请求">#{request}</Fact>}
          {facts.check && <Fact name="检查"><span className={facts.check === "通过" ? "" : "text-destructive"}>{facts.check}</span></Fact>}
        </dl>
        {member && <button type="button" onClick={() => openMember(member.id)} className="mt-1 flex h-[30px] w-fit items-center rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected">进入会话</button>}
      </div>
      {facts.steps.length > 0 && <div className="min-w-0 border-t border-border p-4 min-[1100px]:border-l min-[1100px]:border-t-0">
        <h4 className="mb-2 font-semibold">进度</h4>
        <ol className="flex flex-col">{facts.steps.map(step => <StepLine key={step.name} step={step} />)}</ol>
      </div>}
    </section>
  );
}

const stepWords: Record<TaskStep["state"], string> = { done: "完成", now: "进行中", bad: "没过", ahead: "还没到" };
function StepLine({ step }: { step: TaskStep }) {
  const zone = useZone();
  return (
    <li className="flex h-[30px] items-center gap-2.5 text-small">
      <span aria-hidden="true" className="flex w-4 flex-none justify-center">
        {step.state === "done" ? <Check size={13} className="text-(--role-green)" /> : step.state === "bad" ? <X size={13} className="text-destructive" />
          : <span className={`size-[7px] rounded-full ${step.state === "now" ? "bg-running" : "bg-idle"}`} />}
      </span>
      <span className="sr-only">{stepWords[step.state]}：</span>
      <span className={`min-w-0 flex-1 truncate ${step.state === "ahead" ? "text-text-secondary" : ""}`}>{step.name}</span>
      {step.at && <time dateTime={step.at} className="flex-none text-caption text-muted-foreground">{readTime(step.at, zone)}</time>}
    </li>
  );
}
