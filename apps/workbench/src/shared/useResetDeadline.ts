import { useEffect, useReducer } from "react";

/** Refresh the words on an open page at the recorded deadline. This never releases a hold. */
export function useResetDeadline(deadline: number) {
  const [, refresh] = useReducer(count => count + 1, 0);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: number;
    const schedule = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) refresh();
      else timer = window.setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [deadline]);
}
