/**
 * How hard to think is offered only where the engine's own list of models has been read, and that may come after the options were first made.
 * Where the model in hand says no steps, the options are asked for again: on coming here, and three times more five seconds apart.
 */
import { useEffect } from "react";
import { ask, useLink, useSpace } from "../../data/hooks";

export function useAskForDepths(unread: boolean): void {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  useEffect(() => {
    if (!unread || !online) return;
    let timer: number | undefined, more = 3;
    const again = () => {
      void ask("resource.refresh", { spaceId, ref: { name: "ownOptions" } });
      if (more-- > 0) timer = window.setTimeout(again, 5_000);
    };
    again();
    return () => clearTimeout(timer);
  }, [spaceId, unread, online]);
}
