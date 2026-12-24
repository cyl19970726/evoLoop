// The words of a group-origin notice (docs/architecture/group-assistant-harness.md §5.7): the task's name, what became of it and where to look.
// It goes to the group assistant, which decides what to tell the group and sends it through the send gate itself; nothing here reaches the group.
import type { TaskOriginChange } from "@evoloop/adapter-postgres/task-origin";
import type { GroupHarnessEntry } from "./configuration.js";

const when = (at: string, timeZone: string): string => new Intl.DateTimeFormat("zh-CN", { timeZone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
  .format(new Date(at));
const short = (text: string, length: number): string => { const chars = Array.from(text.replace(/\s+/g, " ").trim()); return chars.length > length ? `${chars.slice(0, length).join("")}…` : chars.join(""); };

export function originNoticeText(change: TaskOriginChange, entry: Pick<GroupHarnessEntry, "projectId" | "timeZone">): string {
  const task = `「${short(change.title, 60)}」`;
  const result = {
    done: `${task}办完了。`,
    awaiting_use: `${task}做好了，已经交付并通过验收；但还没有在真实场景用过，现在还不能说已经能用。真用过以后，好不好用都会再告诉你。`,
    returned: `${task}验收没通过，退回重做${change.reason ? `：${short(change.reason, 120)}` : "。"}`,
    used_bad: `${task}在真实场景用过了，但不好用${change.reason ? `：${short(change.reason, 120)}` : "。"}还要接着改，改好会再告诉你。`,
    cancelled: `${task}停下了，不再做。`,
    rescheduled: change.dueAt ? `${task}的截止时间改到 ${when(change.dueAt, entry.timeZone)}。` : `${task}不再有截止时间。`,
  }[change.kind];
  return [`你们群提的任务${result}`,
    "要不要告诉群里、怎么说，由你决定；回群照旧用 evoloop group send，经发送闸门。",
    `查看：evoloop task ${change.taskId} --project ${entry.projectId}`].join("\n");
}
