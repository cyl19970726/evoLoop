/**
 * A record whose answer was lost: the client goes on asking the service about it by the same operation ID, and this says what came of it.
 * Nothing is sent again from here.
 */
import { useEffect, useRef, useState } from "react";
import { refusalWords } from "../agent/words";
import { ask, useOperations, useSpace } from "../../data/hooks";

/** How long after the client stopped asking the record is given to show up before it is called not received. */
const grace = 6_000;

export function useWaiting(operationId: string | null, arrived: boolean, on: { done: () => void; refused: (why: string) => void; lost: () => void }, taskId: string) {
  const { id: spaceId } = useSpace();
  const operation = useOperations().find(item => item.operationId === operationId);
  const asking = operation?.state === "sending" || operation?.state === "unconfirmed", refused = operation?.state === "refused" ? operation.error : null;
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    if (!operationId) return undefined;
    if (arrived) { latest.current.done(); return undefined; }
    if (refused) { latest.current.refused(refusalWords(refused)); void ask("operation.dismiss", { spaceId, operationId }); return undefined; }
    if (asking) return undefined;
    void ask("resource.refresh", { spaceId, ref: { name: "task", id: taskId } });
    const timer = setTimeout(() => latest.current.lost(), grace);
    return () => clearTimeout(timer);
  }, [operationId, arrived, asking, refused, spaceId, taskId]);
}

/** The operation a form is waiting for, kept while the window lives: coming back to the page does not offer to send it again. */
const unanswered = new Map<string, { operationId: string; said: string[] }>();
export function useKeptOperation(key: string) {
  const [kept, setKept] = useState(() => unanswered.get(key) ?? null);
  const keep = (next: { operationId: string; said: string[] } | null) => {
    if (next) unanswered.set(key, next);
    else unanswered.delete(key);
    setKept(next);
  };
  return [kept, keep] as const;
}

export const checking = "还没确认收到，正在核对。";
export const notReceived = "服务没有收到，可以再交一次。";
