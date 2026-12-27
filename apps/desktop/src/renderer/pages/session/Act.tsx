/** One press that changes where a session of one's own stands: made again, or taken up again. */
import { useState } from "react";
import { Button } from "@evoloop/ui";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useLink, useSpace } from "../../data/hooks";
import { noAnswer, NotDone } from "../../shell/NotDone";
import { operationFor } from "./operation";

export function Act({ session, what, label }: { session: OwnSession; what: "own.retry" | "own.resume"; label: string }) {
  const { id: spaceId } = useSpace(), link = useLink();
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const press = async () => {
    const operationId = operationFor(`${what}:${session.id}:${session.version}`);
    setBusy(true); setTrouble(null);
    const reply = await ask(what, { spaceId, id: session.id, operationId });
    setBusy(false);
    if (!reply.ok) setTrouble(reply.error.code === "UNREACHABLE" ? noAnswer : reply.error.message);
  };
  return (
    <>
      {trouble && <NotDone unknown={trouble === noAnswer} className="text-label">{trouble}</NotDone>}
      <Button variant="secondary" size="compact" disabled={busy || link.state === "offline" || link.state === "stopped"} onClick={() => void press()}>{label}</Button>
    </>
  );
}
