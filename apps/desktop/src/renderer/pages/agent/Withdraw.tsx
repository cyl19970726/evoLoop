import { useRef, useState } from "react";
import { ask } from "../../data/hooks";
import { refusalWords } from "./words";

/** 撤回. What did not go through is said beside it. */
export function Withdraw({ run, className }: { run: () => Promise<string | null>; className: string }) {
  const [trouble, setTrouble] = useState<string | null>(null), busy = useRef(false);
  const press = async () => {
    if (busy.current) return;
    busy.current = true; setTrouble(null);
    setTrouble(await run());
    busy.current = false;
  };
  return <>
    <button type="button" className={`flex-none whitespace-nowrap ${className}`} onClick={() => void press()}>撤回</button>
    {trouble && <span role="alert">{trouble}</span>}
  </>;
}

/** A message queued in a Session and not read yet. The service says when somebody changed it first; then once more at that version. */
export async function withdrawMessage(spaceId: string, messageId: string): Promise<string | null> {
  const run = (expectedVersion: number) => ask("command.run", { spaceId, command: { type: "session.message.cancel", messageId, expectedVersion, reason: "使用者撤回" } });
  let reply = await run(1);
  if (reply.ok && reply.value.status === "rejected" && reply.value.currentVersion !== null) reply = await run(reply.value.currentVersion);
  if (!reply.ok) return refusalWords(reply.error, "没撤回成");
  if (reply.value.status === "unconfirmed") return "还没确认撤回，正在核对。";
  if (reply.value.status !== "rejected") return null;
  // Turned away at the door the service did not look at it: nothing says it was read.
  return reply.value.error.code === "UNAVAILABLE" ? refusalWords(reply.value.error, "没撤回成") : "没撤回成，它可能已经读到了。";
}

/** Words the seat still keeps. */
export async function withdrawHeld(spaceId: string, seatId: string, messageId: string): Promise<string | null> {
  const reply = await ask("chat.withdraw", { spaceId, seatId, messageId });
  return reply.ok ? null : refusalWords(reply.error, "没撤回成");
}
