// Tasks written before the service refused them (ACCEPTANCE_UNSIGNABLE) and still waiting: what the task list says to do about them.
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { acceptanceAskingOnly, acceptanceLinesToCopy } from "@evoloop/core";

/** The delivery names a person, and only an agent may sign for it: nobody can. A Flow's own members sign for its Tasks, whoever the consumer is. */
export const nobodyCanSign = (task: Pick<LeaderWorkTask, "delivery" | "flowSteps">, isPerson: (id: string) => boolean): boolean =>
  task.delivery?.acceptanceMode === "independent_agent" && !!task.delivery.consumer && !task.flowSteps?.length && isPerson(task.delivery.consumer);

export function mendAcceptance(task: LeaderWorkTask, isPerson: (id: string) => boolean): LeaderWorkTask {
  if (task.phase !== "awaiting_acceptance") return task;
  const how = `先 task.reopen，再用 task.update 照抄这两行：\n${acceptanceLinesToCopy}`;
  if (task.reader?.kind === "purpose-unspecified")
    return { ...task, nextAction: `没写请 ${task.reader.consumer} 做什么，不会算在等 ${task.reader.consumer}。${how}\n${acceptanceAskingOnly}` };
  if (nobodyCanSign(task, isPerson)) {
    const { consumer } = task.delivery!;
    return { ...task, responsible: { kind: "role", id: task.owner ?? null, label: "负责职责" },
      nextAction: `验收人 ${consumer} 是真人，验收方式却是由智能体验：${consumer} 签不了，别人也签不了。${how}\n要智能体验，把 consumer 换成那个智能体的业务身份，或者写 null。` };
  }
  return task;
}
