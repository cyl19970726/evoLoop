// When the agreed date for a real use comes (DEC-073) the named party is told once per Delivery and agreement. A person without a
// managed Session is not messaged: the item waits in `GET /live-use` and `work inbox`. Nothing is counted or closed by the date.
import type { LiveUseWaiting, LiveUseWaitingView } from "@evoloop/contracts";
import { beijing } from "@evoloop/core";
import { fixedId } from "../task-attention/recheck.js";
import type { AttentionPostResult } from "../session-attention/pump.js";

export interface LiveUseReminderDeps {
  waiting(projectId: string): Promise<LiveUseWaitingView>;
  session(projectId: string, actorId: string): Promise<string | null>;
  post(projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
}

export const liveUseText = (item: LiveUseWaiting): string =>
  `【到日子该真用了】任务「${item.title}」（${item.taskId}）已经交了，约你在 ${beijing(item.plan!.dueAt)} 之前到${item.plan!.where}用一次。\n` +
  "用过后记 task.liveUse.record，写看到了什么；不好就记 bad，任务回原作者返工。过了时间不会自动算过，也不会自动关闭。";

export class LiveUseReminder {
  // Only saves the next round a look: the fixed message id is what keeps a restart from sending a second message.
  private readonly told = new Set<string>();
  constructor(private readonly deps: LiveUseReminderDeps) {}
  async remind(projectId: string): Promise<void> {
    for (const item of (await this.deps.waiting(projectId)).items) {
      if (!item.due) continue;
      const key = [projectId, item.deliveryId, item.planVersion!] as const;
      const messageId = fixedId("live-use-message", ...key);
      if (this.told.has(messageId)) continue;
      const sessionId = await this.deps.session(projectId, item.plan!.by);
      if (!sessionId) continue;
      const result = await this.deps.post(projectId, sessionId, liveUseText(item), messageId, fixedId("live-use-operation", ...key));
      if (result.ok || result.definitelyRejected) this.told.add(messageId);
    }
  }
}
