/** One press that changes where a session of one's own stands: made again, or taken up again. */
import { useRef, useState } from "react";
import { Button } from "@evoloop/ui";
import { ownSessionsFull, type OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useLink, useResource, useSpace } from "../../data/hooks";
import { noAnswer, NotDone } from "../../shell/NotDone";
import { Full } from "./Full";
import { operationFor } from "./operation";

export function Act({ session, what, label, onOpen }: { session: OwnSession; what: "own.retry" | "own.resume"; label: string; onOpen: (id: string) => void }) {
  const { id: spaceId } = useSpace(), link = useLink();
  const most = useResource("ownOptions").data?.maxOpen;
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  // Taking it up needs a place, and none is free: the ones that can be ended, and once one is, it is taken up.
  const [full, setFull] = useState<string | null>(null), roomed = useRef(() => {});
  const press = async () => {
    const operationId = operationFor(`${what}:${session.id}:${session.version}`);
    setBusy(true); setTrouble(null);
    const reply = await ask(what, { spaceId, id: session.id, operationId });
    setBusy(false);
    const noPlace = !reply.ok && reply.error.code === ownSessionsFull;
    setFull(noPlace ? reply.error.message : null);
    if (!reply.ok && !noPlace) setTrouble(reply.error.code === "UNREACHABLE" ? noAnswer : reply.error.message);
  };
  roomed.current = () => void press();
  return (
    <>
      {full && <div className="w-full"><Full said={full} most={most} onOpen={onOpen} onRoom={() => roomed.current()} /></div>}
      {trouble && <NotDone unknown={trouble === noAnswer} className="text-label">{trouble}</NotDone>}
      <Button variant="secondary" size="compact" disabled={busy || link.state === "offline" || link.state === "stopped"} onClick={() => void press()}>{label}</Button>
    </>
  );
}
