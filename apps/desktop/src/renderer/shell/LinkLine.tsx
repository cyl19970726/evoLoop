import { useEffect, useState, type ReactNode } from "react";
import type { LinkView } from "../../shared/bridge";
import { ask, useResource, useSpace, useZone } from "../data/hooks";
import { computerZone, readTime, zoneName } from "../../shared/day";
import { useTrust } from "../pages/trust";

/** A break shorter than this is a blip: it says "reconnecting". Longer: it says how old what is on screen is. */
const blipMs = 10_000;

/** Nothing while all is well. Otherwise one line above the account, never over the page: that the link is down, or that the times are this computer's. */
/** `headed`: the page on screen says at its head that the link is down (pages/agent/Header.tsx): it is not said a second time here. */
export function LinkLine({ link, headed = false }: { link: LinkView; headed?: boolean }) {
  const { id } = useSpace();
  const zone = useZone(), written = useResource("zone"), lately = useTrust(written);
  const since = link.state === "offline" ? Date.parse(link.since) : null;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const left = since + blipMs - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => redraw(count => count + 1), left);
    return () => clearTimeout(timer);
  }, [since]);
  if (link.state === "connecting" || headed && link.state === "offline") return null;
  // Said only on the service's own word just now that none is written: offline, only that is said.
  if (link.state === "online") {
    return lately === "fresh" && written.data && !written.data.timeZone
      ? <Line words={`项目没定时区，按这台电脑的：${zoneName(computerZone())}`} /> : null;
  }
  const words = link.state === "stopped" ? link.error.message
    : Date.now() - since! < blipMs ? "正在重新连接" : link.heardAt && zone ? `离线，内容截至 ${readTime(link.heardAt, zone)}` : "离线";
  return <Line words={words}><button type="button" onClick={() => void ask("link.retry", { spaceId: id })} className="flex-none rounded-sm text-foreground hover:underline">重试</button></Line>;
}

function Line({ words, children }: { words: string; children?: ReactNode }) {
  return (
    <div role="status" className="mx-2.5 mb-2 flex items-start gap-2 text-label text-text-secondary">
      <span aria-hidden="true" className="mt-[7px] size-1.5 flex-none rounded-full bg-warning" />
      <span className="flex-1">{words}</span>
      {children}
    </div>
  );
}
