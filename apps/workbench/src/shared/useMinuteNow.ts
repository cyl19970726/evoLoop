// The time a page reads its rolling windows and "later" against (过去 24 小时, 约好以后再看): now, moved on each minute and whenever the
// window comes back into focus, while the page is active. One clock for 今天 and the task list.
import { useEffect, useState } from "react";

export function useMinuteNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", tick); };
  }, [active]);
  return now;
}
