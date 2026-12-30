import { useEffect, useState } from "react";
import type { LinkView } from "../../shared/bridge";
import { ask, useSpace, useZone } from "../data/hooks";
import { readTime } from "../../shared/day";

/** A break shorter than this is a blip and mends by itself: nothing is written. Longer: since when what is on screen has not been heard of. */
const blipMs = 10_000;

/** Nothing while all is well. Otherwise one line above the account, never over the page: that the link is down, or that the system keychain keeps it waiting.
 * `headed`: the page on screen says at its head that the link is down (pages/agent/Header.tsx): it is not said a second time here. */
export function LinkLine({ link, headed = false }: { link: LinkView; headed?: boolean }) {
  const { id } = useSpace(), zone = useZone();
  const since = link.state === "offline" ? Date.parse(link.since) : null;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const left = since + blipMs - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => redraw(count => count + 1), left);
    return () => clearTimeout(timer);
  }, [since]);
  // What waits for the person is not said at the head of a page, and there is nothing to try again: the dialog is where it goes on.
  const keychain = link.state === "connecting" && !!link.keychain;
  if (!keychain && (link.state === "connecting" || link.state === "online" || headed && link.state === "offline" || since !== null && Date.now() - since < blipMs)) return null;
  const words = link.state === "stopped" ? link.error.message : link.state !== "offline" ? "等钥匙串" : link.heardAt && zone ? `离线 ${readTime(link.heardAt, zone)}` : "离线";
  return (
    <div role="status" className="mx-2.5 mb-2 flex items-start gap-2 text-label text-text-secondary">
      <span aria-hidden="true" className={`mt-[7px] size-1.5 flex-none rounded-full ${keychain ? "bg-warning" : "bg-destructive"}`} />
      <span className="flex-1">{words}</span>
      {!keychain && <button type="button" onClick={() => void ask("link.retry", { spaceId: id })} className="flex-none rounded-sm text-foreground hover:underline">再试</button>}
    </div>
  );
}
