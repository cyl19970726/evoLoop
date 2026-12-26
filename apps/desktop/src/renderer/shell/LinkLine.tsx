import { useEffect, useState } from "react";
import type { LinkView } from "../../shared/bridge";
import { ask, useSpace, useZone } from "../data/hooks";
import { readTime } from "../../shared/day";

/** A break shorter than this is a blip: it says "reconnecting". Longer: it says how old what is on screen is. */
const blipMs = 10_000;

/** Nothing while all is well. Otherwise one line above the account, never over the page. */
export function LinkLine({ link }: { link: LinkView }) {
  const { id } = useSpace();
  const zone = useZone();
  const since = link.state === "offline" ? Date.parse(link.since) : null;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const left = since + blipMs - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => redraw(count => count + 1), left);
    return () => clearTimeout(timer);
  }, [since]);
  if (link.state === "online" || link.state === "connecting") return null;
  const words = link.state === "stopped" ? link.error.message
    : Date.now() - since! < blipMs ? "正在重新连接" : link.heardAt && zone ? `离线，内容截至 ${readTime(link.heardAt, zone)}` : "离线";
  return (
    <div role="status" className="mx-2.5 mb-2 flex items-start gap-2 text-label text-text-secondary">
      <span aria-hidden="true" className="mt-[7px] size-1.5 flex-none rounded-full bg-warning" />
      <span className="flex-1">{words}</span>
      <button type="button" onClick={() => void ask("link.retry", { spaceId: id })} className="flex-none rounded-sm text-foreground hover:underline">重试</button>
    </div>
  );
}
