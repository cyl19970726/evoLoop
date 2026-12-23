/**
 * 今天 (canvas board Today): what waits for the person first, answered where it is; then what is being done, what got finished today, and
 * the goals. A block with no facts behind it is not drawn.
 */
import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { stillWaiting, type TeamMember } from "../../shared/team";
import { useResource } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import "./agent/agent.css";
import { taskFacts } from "./task";
import { day, waitingInOrder } from "./today/order";
import { Doing, Done, Section } from "./today/Work";
import { useTaskDetails } from "./today/useTaskDetails";
import { answeredHere, Waiting } from "./today/Waiting";

/** Redraws once a minute, for how long things have waited. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  return now;
}

/** Rows shown before "还有 N 件". The done ones are read one by one, so only the newest are looked at. */
const doingShown = 8, doneRead = 24;

export function TodayPage({ onOpenAgent }: { onOpenAgent: (memberId: string) => void }) {
  const decisions = useResource("decisions"), team = useResource("team").data, tasks = useResource("tasks").data;
  const goals = useResource("goals").data, stages = useResource("stages").data;
  const now = useNow();

  const open = decisions.data ? stillWaiting(decisions.data, new Date(now)) : null;
  const waiting = open ? waitingInOrder(open) : [];
  const members = team?.members ?? [];
  const memberOf = (sessionId: string): TeamMember | undefined => members.find(member => member.sessionIds.includes(sessionId));
  const memberOfRole = (roleId: string): TeamMember | undefined => members.find(member => member.roleId === roleId);

  // The list is in the order of random IDs: from a first page of many, any count would be wrong, so then no Task is drawn.
  const complete = !!tasks && !tasks.nextCursor;
  const whole = complete ? tasks.items : [];
  const underWay = whole.filter(task => task.state === "in_progress");
  const finished = whole.filter(task => task.state === "done").slice(0, doneRead);
  const { details, readers } = useTaskDetails([...underWay.slice(0, doingShown), ...finished].map(task => task.id));
  const owners = new Set(underWay.map(task => task.owner));
  const others = members.filter(member => (member.state === "working" || member.state === "blocked") && !owners.has(member.roleId));
  const done = finished.flatMap(task => {
    const detail = details.get(task.id);
    if (!detail) return [];
    const at = detail.closures?.at(-1)?.createdAt ?? detail.revision.createdAt;
    return day(at) === day(now) ? [{ id: task.id, title: task.title, used: taskFacts(detail).used }] : [];
  });
  const here = answeredHere();
  const answeredToday = decisions.data?.recentlyAnswered?.filter(item => day(item.at) === day(now)) ?? [];
  const answeredElsewhere = answeredToday.filter(item => !here.has(item.id));
  const aims = goals?.items ?? [];
  // Goals stand beside the work; with no work to show they take the width instead of leaving half the page empty.
  const busySide = underWay.length > 0 || others.length > 0 || done.length > 0 || answeredElsewhere.length > 0;

  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="今天">{new Date(now).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "short" })}</PageHead>
      {readers}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[1192px] flex-col gap-5 px-7 py-5">
          {!decisions.data && <p role="status" className="text-text-secondary">{decisions.freshness === "failed" ? decisions.error?.message : decisions.freshness === "saved" ? "离线，这一页还没读过" : "正在读"}</p>}
          {open && !waiting.length && (
            <div role="status" className="appear flex items-center gap-4 rounded-lg border border-border bg-card px-5 py-6">
              <span aria-hidden="true" className="flex size-10 flex-none items-center justify-center rounded-full border border-(--role-green) text-(--role-green)"><Check size={20} /></span>
              <p className="text-heading">没有等你的事</p>
              <dl className="ml-auto flex gap-8">
                {[...complete ? [["在做", underWay.length + others.filter(member => member.state === "working").length], ["今天办完", done.length]] : [], ["今天定过", answeredToday.length]].map(([name, count]) =>
                  <div key={name} className="flex flex-col items-end"><dt className="order-2 text-caption text-muted-foreground">{name}</dt><dd className="text-heading tabular-nums">{count}</dd></div>)}
              </dl>
            </div>
          )}
          <Waiting items={waiting} total={waiting.length} now={now} memberOf={memberOf} onOpenAgent={onOpenAgent} />
          <div className={`grid items-start gap-5 ${aims.length && busySide ? "min-[1100px]:grid-cols-[minmax(0,1fr)_372px]" : ""}`}>
            {busySide && <div className="flex min-w-0 flex-col gap-5">
              {(underWay.length > 0 || others.length > 0) && <Section name="正在做" count={underWay.length + others.length}>
                <Doing tasks={underWay.slice(0, doingShown)} details={details} others={others} now={now} memberOfRole={memberOfRole} onOpenAgent={onOpenAgent} />
                {underWay.length > doingShown && <p className="text-label text-text-secondary">还有 {underWay.length - doingShown} 件</p>}
              </Section>}
              {done.length > 0 && <Section name="今天办完的" count={done.length}><Done items={done} /></Section>}
              {answeredElsewhere.length > 0 && <Section name="今天定过的" count={answeredElsewhere.length}>
                <ul className="overflow-hidden rounded-lg border border-border bg-card">
                  {answeredElsewhere.map(item => (
                    <li key={item.id} className="flex min-h-[40px] items-center gap-3 border-t border-border px-3.5 first:border-t-0">
                      <span className="min-w-0 flex-1 truncate text-text-secondary">{item.title}</span>
                      <span className="max-w-[50%] flex-none truncate font-semibold">{item.answer}</span>
                    </li>
                  ))}
                </ul>
              </Section>}
            </div>}
            {aims.length > 0 && <Section name="目标">
              <ul className={busySide ? "overflow-hidden rounded-lg border border-border bg-card" : "grid gap-2.5 min-[1100px]:grid-cols-2 [&>li]:rounded-lg [&>li]:border [&>li]:border-border [&>li]:bg-card"}>
                {aims.map(goal => {
                  const stage = stages?.find(item => item.goalId === goal.id && item.state === "active");
                  return (
                    <li key={goal.id} className={`flex flex-col gap-1 px-3.5 py-3 ${busySide ? "border-t border-border first:border-t-0" : ""}`}>
                      <p className="line-clamp-2 select-text font-semibold">{goal.outcome}</p>
                      {stage && <p className="line-clamp-2 text-label text-text-secondary">{stage.deliverable}</p>}
                    </li>
                  );
                })}
              </ul>
            </Section>}
          </div>
        </div>
      </div>
    </div>
  );
}
