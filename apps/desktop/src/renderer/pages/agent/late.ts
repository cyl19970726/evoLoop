import { useEffect, useState } from "react";

/** True once this has been on the page this long. */
export function useLate(ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), ms); return () => clearTimeout(timer); }, [ms]);
  return late;
}

/** Words the service has and has not said why they wait: this long after, they are said to be queued and can be taken back. */
export const unsaidWait = 2_000;
