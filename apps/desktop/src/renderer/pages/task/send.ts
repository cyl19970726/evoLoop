/** The hooks over `./kept`: kept like drafts on this computer, and asked about until the service has said. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChatTarget, OperationStanding } from "../../../shared/bridge";
import { DraftBox } from "../../data/draft";
import { ask, useLink, useOperations, useSpace } from "../../data/hooks";
import { refusalWords } from "../agent/words";
import { finished, going, heard, readKept, sayOnce, sayState, type Kept, type PageUp } from "./kept";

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

/** Words said to an agent by a button. `key` (`sayKey`) names what is said; "told" only once the service has them. */
export function useSay(key: string, target: ChatTarget | null) {
  const { id: spaceId } = useSpace();
  const [kept, keep] = useKept(key);
  const [wrong, setWrong] = useState<{ key: string; words: string } | null>(null);
  useStanding(kept && !going.has(kept.operationId) ? kept.operationId : null, "chat", standing => {
    const fate = heard(key, kept, standing, keep);
    if (fate === "refused" && standing.state === "refused") setWrong({ key, words: refusalWords(standing.error) });
    else if (fate === "unsure") setWrong({ key, words: "发出去没有不清楚，到对话里看一眼" });
  });
  const send = useCallback(async (words: string) => {
    if (!target) return;
    setWrong(null);
    const why = await sayOnce(key, words, kept, keep, operationId => ask("chat.send", { spaceId, target, content: words, operationId }));
    if (why) setWrong({ key, words: refusalWords(why) });
  }, [target, kept, key, keep, spaceId]);
  return { state: sayState(key, kept), trouble: wrong?.key === key ? wrong.words : null, send };
}

/** Clears the records no page will come back for, once it is known what became of them. Undefined: somewhere else does it now. */
export function useSettleKept(page: PageUp | undefined) {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const operations = useOperations().map(item => `${item.operationId} ${item.state}`).join();
  const up = page === undefined ? undefined : JSON.stringify(page);
  useEffect(() => {
    if (up === undefined || !online) return undefined;
    let live = true;
    void (async () => {
      const found = await ask("draft.under", { spaceId, prefix: "task-" });
      for (const { key, text } of found.ok ? found.value.drafts : []) {
        const kept = readKept(text);
        if (!live || !kept) continue;
        const answer = await ask("operation.look", { spaceId, operationId: kept.operationId, kind: key.startsWith("task-say:") ? "chat" : "command" });
        if (!live || !answer.ok || !finished(key, kept, answer.value, JSON.parse(up) as PageUp)) continue;
        if (answer.value.state === "refused") void ask("operation.dismiss", { spaceId, operationId: kept.operationId });
        const box = DraftBox.shown(spaceId, key);
        if (box) box.type("");
        else void ask("draft.write", { spaceId, key, text: "" });
      }
    })();
    return () => { live = false; };
  }, [spaceId, online, operations, up]);
}
