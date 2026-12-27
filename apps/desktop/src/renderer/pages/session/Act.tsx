/** One press that changes where a session of one's own stands: made again, or taken up again. */
import { useState } from "react";
import { Button } from "@evoloop/ui";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useLink, useSpace } from "../../data/hooks";
import { Failed } from "../../shell/Failed";
import { operationFor } from "./operation";

export function Act({ session, what, label }: { session: OwnSession; what: "own.retry" | "own.resume"; label: string }) {
  const { id: spaceId } = useSpace(), link = useLink();
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const press = async () => {
    const operationId = operationFor(`${what}:${session.id}:${session.version}`);
    setBusy(true); setTrouble(null);
    const reply = await ask(what, { spaceId, id: session.id, operationId });
    setBusy(false);
    if (!reply.ok) setTrouble(reply.error.code === "UNREACHABLE" ? "没收到回话，再按一次，不会做两遍。" : reply.error.message);
  };
  return (
    <>
      {trouble && <Failed className="text-label">{trouble}</Failed>}
      <Button variant="secondary" size="compact" disabled={busy || link.state === "offline" || link.state === "stopped"} onClick={() => void press()}>{label}</Button>
    </>
  );
}
