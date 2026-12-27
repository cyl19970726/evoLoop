// When the agreed date for a real use comes (DEC-073) the named party is told once per Delivery and agreement. A person without a
// managed Session is not messaged: the item waits in `GET /live-use` and `work inbox`. Nothing is counted or closed by the date.
import type { LiveUseWaiting, LiveUseWaitingView } from "@evoloop/contracts";
import { beijing } from "@evoloop/core";
import { fixedId } from "../task-attention/recheck.js";
import type { AttentionPostResult } from "../session-attention/pump.js";

export interface LiveUseReminderDeps {
  /** `unread`: which of them somebody else tells could not be read, so all of them are here. */
  waiting(projectId: string, unread: (error: unknown) => void): Promise<LiveUseWaitingView>;
  session(projectId: string, actorId: string): Promise<string | null>;
  post(projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
  log(line: string): void;
}

// People read the first lines; the command and the identifiers an agent needs sit on their own last line.
export const liveUseText = (item: LiveUseWaiting): string =>
  `【到日子该真用了】任务「${item.title}」已经交了，约你在 ${beijing(item.plan!.dueAt)}之前到${item.plan!.where}用一次。\n` +
  "用过后记一条真用记录，写你看到了什么；记成“不好”，任务会退回原作者返工。过了时间不会自动算过，也不会自动关闭。\n" +
  `（智能体用：task.liveUse.record，taskId ${item.taskId}，deliveryId ${item.deliveryId}；result 填 good 或 bad）`;

export class LiveUseReminder {
  // Only saves the next round a look: the fixed message id is what keeps a restart from sending a second message.
  private readonly told = new Set<string>();
  /** Projects of which it was logged, so that not every round says it again. */
  private readonly unread = new Set<string>();
  constructor(private readonly deps: LiveUseReminderDeps) {}
  async remind(projectId: string): Promise<void> {
    const failed: unknown[] = [], { items } = await this.deps.waiting(projectId, error => { failed.push(error); });
    if (!failed.length) this.unread.delete(projectId);
    else if (!this.unread.has(projectId)) {
      this.unread.add(projectId);
      this.deps.log(`Live use reminders: the improvement tasks of project ${projectId} could not be read (${(failed[0] as { code?: string } | null)?.code ?? "no code"}); every reminder is sent`);
    }
    for (const item of items) {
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
