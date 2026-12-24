/** One press that changes where a session of one's own stands: made again, or taken up again. */
import { useState } from "react";
import { Button } from "@evoloop/ui";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useLink, useSpace } from "../../data/hooks";

/** Pressed again before anything changed, it is the same request: the service does it once. */
const numbers = new Map<string, string>();

export function Act({ session, what, label }: { session: OwnSession; what: "own.retry" | "own.resume"; label: string }) {
  const { id: spaceId } = useSpace(), link = useLink();
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const press = async () => {
    const about = `${what}:${session.id}:${session.version}`, operationId = numbers.get(about) ?? crypto.randomUUID();
    numbers.set(about, operationId);
    setBusy(true); setTrouble(null);
    const reply = await ask(what, { spaceId, id: session.id, operationId });
    setBusy(false);
    if (!reply.ok) setTrouble(reply.error.code === "UNREACHABLE" ? "没收到回话，再按一次，不会做两遍。" : reply.error.message);
  };
  return (
    <>
      {trouble && <span role="alert" className="text-label text-warning">{trouble}</span>}
      <Button variant="secondary" size="compact" disabled={busy || link.state === "offline" || link.state === "stopped"} onClick={() => void press()}>{label}</Button>
    </>
  );
}
