/** A project of real size for 目标与任务: made-up goals, stages and Tasks, the same ones every time. */
import type { GoalMap, GoalMapTask, TaskPlace } from "../../src/shared/goal-map";
import { stageStatusLabel, type StageStatus } from "@evoloop/contracts/stage-projection";
import { uuid } from "./service";

const goals = ["新来的人半小时内能办完第一件事", "每笔账都对得上，差一分也查得到原因", "出了问题先知道的是我们，不是客户", "一个人带得动整支队伍，每天只看一次", "换电脑、断网、重启都不丢东西", "旧系统的资料全部搬过来，查得到出处"];
const things = ["导出申请记录", "登录页在窄屏上错位", "对账单按月归档", "消息送达回执", "离线时先存着", "新人引导第一步", "每日小结的格式", "搜索结果排序", "图片上传失败时的说法", "权限说明页", "重复扣款核对", "备份恢复演练", "设备更换流程", "旧资料编号规则", "提醒的频率"];
const doing = ["补一张步骤图", "改到能自己重试", "写清楚哪里会出错", "查一遍为什么慢", "定下格式", "接上新接口", "去掉多余的一步"];
const people = ["统筹", "独立体验", "开发", "资料整理"];
const statuses: StageStatus[] = ["achieved", "partially_achieved", "overdue_awaiting_review", "in_progress", "in_progress", "accepted_no_tasks"];

/** How many of every hundred stand at each place, as in a project a few weeks old. */
const mix: Array<[TaskPlace, number]> = [["used", 38], ["handed_over", 24], ["waiting_you", 6], ["waiting_other", 9], ["rework", 4], ["doing", 7], ["not_started", 8], ["cancelled", 4]];
const spread = mix.flatMap(([place, count]) => Array.from({ length: count }, () => place));

/** `now` in milliseconds: everything stands where it does since some time before it. */
export function goalMap(count = 300, now = Date.UTC(2026, 0, 15, 4)): GoalMap {
  const stages = goals.flatMap((_, goal) => Array.from({ length: 4 + goal % 3 }, (_, n) => {
    const status = statuses[(goal + n) % statuses.length]!;
    return { id: uuid(7000 + goal * 10 + n), goalId: uuid(6000 + goal), name: `${things[(goal * 5 + n * 3) % things.length]!}做到能用`, dueOn: new Date(now + (n * 5 - 9) * 86_400_000).toISOString().slice(0, 10), status, statusLabel: stageStatusLabel[status], current: n === 2, reviewForYou: status === "overdue_awaiting_review" && goal % 2 === 0 };
  }));
  const tasks = Array.from({ length: count }, (_, n): GoalMapTask => {
    // 37 and 100 have no common divisor: every hundred Tasks hold each place exactly as often as the mix says.
    const place = spread[n * 37 % 100]!, loose = n % 23 === 7, stage = loose ? null : stages[n * 7 % stages.length]!;
    return { id: uuid(100_000 + n), title: `${things[n % things.length]!}，${doing[Math.floor(n / things.length) % doing.length]!}${n % 31 === 5 ? "，顺便把上一次没说清楚的几处例外情况也一起写进说明里" : ""}`,
      goalId: stage?.goalId ?? null, stageId: stage?.id ?? null, place, since: n % 29 === 3 ? null : new Date(now - (n * 53 % 300 + 1) * 3_600_000).toISOString(),
      waitingOn: place === "waiting_you" ? "项目所有者" : place === "waiting_other" ? n % 3 ? people[n % people.length]! : null : null, waitingTaskId: place === "waiting_other" && n % 3 === 0 ? uuid(100_000 + (n + 1) % count) : null,
      owner: place === "not_started" && n % 2 ? null : uuid(100 + n % 3), forYou: place === "waiting_you" || place === "handed_over" && n % 40 === 1,
      closed: place === "used" || place === "handed_over" && n % 4 !== 1, useDueAt: place === "handed_over" && n % 4 === 1 ? new Date(now + n % 9 * 86_400_000).toISOString() : null,
      sessionId: place === "doing" ? uuid(200 + n % 3) : null, pullRequest: place !== "not_started" && n % 3 === 0 ? `https://github.com/example/example/pull/${100 + n}` : null };
  });
  return { asOf: new Date(now).toISOString(), today: new Date(now).toISOString().slice(0, 10), timeZone: "UTC", goals: goals.map((outcome, n) => ({ id: uuid(6000 + n), outcome: n % 2 ? outcome : `${outcome}\n\n怎样算达成：连着两周没有人来问。`, measure: null })), stages, tasks, truncated: false };
}
