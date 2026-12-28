import { useEffect, useState } from "react";

/** Draws again once that time has passed: what was said of a time still to come is not said after it. */
export function useUntil(at: string | undefined): void {
  const [, draw] = useState(0);
  useEffect(() => {
    const left = at ? Date.parse(at) - Date.now() : 0;
    if (left <= 0) return;
    // A timer takes no more than this; further off than that it is looked at again then.
    const timer = setTimeout(() => draw(count => count + 1), Math.min(left + 500, 2_147_483_647));
    return () => clearTimeout(timer);
  });
}
