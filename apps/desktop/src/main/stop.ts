/**
 * Stopping what a Session is doing now. The Turn that answers saved words is interrupted through those words (`session.message.interrupt`), which
 * needs their processing record as it is at this moment: read here, so the page asks with the Session alone. A Task's run is stopped as a run.
 */
import { randomUUID } from "node:crypto";
import type { CommandResult } from "@evoloop/contracts";
import type { SessionMessageProcessing, SessionMessageRecord } from "@evoloop/contracts/session-messages";
import { projectPath, ServiceError, type Api } from "./api";

const reason = "使用者在客户端按了停下";
/** A message in one of these states may still be on its way to a Turn. */
const coming = new Set<SessionMessageRecord["state"]>(["queued", "processing"]);
type Listed = Pick<SessionMessageRecord, "id" | "state"> & { processing?: SessionMessageProcessing | null };

export interface StopTiming { waitMs?: number; everyMs?: number }

const ended = () => new ServiceError(409, "TURN_ENDED", "那一轮已经结束了。");

/**
 * `turnId`: the Turn asked to stop; null when nothing was being answered. Throws when it could not be asked. `seen` is the Turn the person was
 * looking at: another one that has begun since is not stopped in its place.
 */
export async function stopTurn(api: Api, projectId: string, sessionId: string, runId: string | undefined, seen?: string, { waitMs = 15_000, everyMs = 200 }: StopTiming = {}): Promise<{ turnId: string | null }> {
  const path = (rest: string) => projectPath(projectId, rest);
  const command = async (body: Record<string, unknown>) => {
    const result = await api.write<CommandResult>("/api/commands", { ...body, projectId, operationId: randomUUID(), reason });
    if (result.status === "rejected") throw new ServiceError(409, result.code, result.message);
  };
  if (runId) { await command({ type: "runtime.run.interrupt", runId }); return { turnId: null }; }

  const until = Date.now() + waitMs;
  for (let moved = 0;;) {
    const { items } = await api.read<{ items: Listed[] }>(path(`/session-work/${encodeURIComponent(`owned:${sessionId}`)}/messages?limit=20`));
    const its = seen && items.find(item => item.processing?.nativeTurnId === seen)?.processing;
    if (its && its.state !== "running" && its.state !== "dispatching") throw ended();
    const running = items.find(item => item.processing?.state === "running" && item.processing.nativeTurnId);
    if (running) {
      const turnId = running.processing!.nativeTurnId!;
      if (seen && turnId !== seen) throw ended();
      // The service interrupts a Turn once: asked already, from here or elsewhere.
      if (running.processing!.interruptOperationId) return { turnId };
      const { message, processing } = await api.read<{ message: SessionMessageRecord; processing: SessionMessageProcessing }>(path(`/session-messages/${running.id}`));
      try {
        await command({ type: "session.message.interrupt", messageId: message.id, sessionId, processingId: processing.id, nativeTurnId: processing.nativeTurnId,
          expectedMessageVersion: message.version, expectedProcessingVersion: processing.version });
        return { turnId };
      } catch (error) {
        const code = error instanceof ServiceError ? error.code : null;
        if (code === "INTERRUPT_ALREADY_REQUESTED") return { turnId };
        if (code !== "VERSION_CONFLICT" || ++moved > 3) throw error;
      }
    } else if (!items.some(item => coming.has(item.state))) return { turnId: null };
    // Sent a moment ago and no Turn yet: it is stopped as soon as there is one.
    if (Date.now() >= until) throw new ServiceError(409, "TURN_NOT_STARTED", "它还没开始，停不了。等一下再按。");
    await new Promise(next => setTimeout(next, everyMs));
  }
}
