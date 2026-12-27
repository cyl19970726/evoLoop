/** 再试一次 at the top of a Session, for a pull request that was not made: what the button of the changes tab does, standing as it stands. */
import { useState } from "react";
import { Button } from "@evoloop/ui";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useLink, useSpace } from "../../data/hooks";
import { Failed } from "../../shell/Failed";
import { prButton, useAskedForPr } from "../scene/asked";
import { operationFor } from "./operation";

export function PrAgain({ session }: { session: OwnSession }) {
  const { id: spaceId } = useSpace(), link = useLink();
  const [sent, askedForPr, pressed] = useAskedForPr(session.sessionId, session.activity === "working");
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const button = prButton(session, sent, pressed);
  const press = async () => {
    const operationId = operationFor(`own.pullRequest:${session.id}:${session.version}`);
    setBusy(true); setTrouble(null);
    const reply = await ask("own.pullRequest", { spaceId, id: session.id, operationId });
    setBusy(false);
    if (reply.ok) askedForPr(session.version);
    else setTrouble(reply.error.code === "UNREACHABLE" ? "没收到回话，再按一次，不会做两遍。" : reply.error.message);
  };
  return (
    <>
      {trouble && <Failed className="text-label">{trouble}</Failed>}
      <Button variant="secondary" size="compact" disabled={busy || button.off || link.state === "offline" || link.state === "stopped"} onClick={() => void press()}>{button.words}</Button>
    </>
  );
}
