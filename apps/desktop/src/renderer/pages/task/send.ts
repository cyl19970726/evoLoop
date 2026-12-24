/** The hooks over `./kept`: kept like drafts on this computer, and asked about until the service has said. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChatTarget, OperationStanding } from "../../../shared/bridge";
import { DraftBox } from "../../data/draft";
import { ask, useLink, useOperations, useSpace } from "../../data/hooks";
import { refusalWords } from "../agent/words";
import { fateOfWords, keptThenSent, readKept, type Kept } from "./kept";

export const checking = "还没确认收到，正在核对。";
export const notReceived = "服务没有收到，可以再交一次。";

/** Undefined while it is being read: nothing is sent then. */
export function useKept(key: string): [kept: Kept | null | undefined, keep: (kept: Kept | null) => void] {
  const { id: spaceId } = useSpace(), box = useMemo(() => new DraftBox(spaceId, key), [spaceId, key]);
  const text = useSyncExternalStore(box.subscribe, box.kept);
  // Also from a page that was left: whichever box is on screen now is told.
  const keep = useCallback((kept: Kept | null) => (DraftBox.shown(spaceId, key) ?? box).type(kept ? JSON.stringify(kept) : ""), [box, spaceId, key]);
  return [useMemo(() => text === undefined ? undefined : readKept(text), [text]), keep];
}

/** Asks what became of an operation until there is an answer. Null: nothing to ask about, or it is being sent right now. */
export function useStanding(operationId: string | null, kind: "chat" | "command", on: (standing: OperationStanding) => void) {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const now = useOperations().find(item => item.operationId === operationId)?.state;
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    if (!operationId) return undefined;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const answer = await ask("operation.look", { spaceId, operationId, kind });
      if (!live) return;
      if (answer.ok) {
        if (answer.value.state === "refused") void ask("operation.dismiss", { spaceId, operationId });
        latest.current(answer.value);
        if (answer.value.state !== "pending") return;
      }
      timer = setTimeout(() => void look(), 3000);
    };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [spaceId, operationId, kind, now, online]);
}

/** Said in this window already: the button does not come back to say the same words twice. */
const told = new Set<string>();
/** Words the client has not answered for yet. */
const going = new Set<string>();

export type SayState = "reading" | "idle" | "waiting" | "told";

/** Words said to an agent by a button. `key` names what is said of which Task; "told" only once the service has them. */
export function useSay(key: string, target: ChatTarget | null) {
  const { id: spaceId } = useSpace();
  const [kept, keep] = useKept(key);
  const [done, setDone] = useState(() => told.has(key)), [trouble, setTrouble] = useState<string | null>(null);
  useStanding(kept && !going.has(kept.operationId) ? kept.operationId : null, "chat", standing => {
    const fate = fateOfWords(standing, kept?.said[1] === "handed");
    if (fate === "pending") return;
    keep(null);
    if (fate === "said") { told.add(key); setDone(true); }
    else setTrouble(standing.state === "refused" ? refusalWords(standing.error) : "发出去没有不清楚，到对话里看一眼");
  });
  const send = useCallback(async (words: string) => {
    if (!target || kept !== null || told.has(key)) return;
    setTrouble(null);
    await keptThenSent([words, "going"], keep, async operationId => {
      going.add(operationId);
      const answer = await ask("chat.send", { spaceId, target, content: words, operationId });
      going.delete(operationId);
      if (answer.ok) keep({ operationId, said: [words, "handed"] });
      else { keep(null); setTrouble(refusalWords(answer.error)); }
    });
  }, [target, kept, key, keep, spaceId]);
  const state: SayState = done ? "told" : kept === undefined ? "reading" : kept ? "waiting" : "idle";
  return { state, trouble, send };
}
