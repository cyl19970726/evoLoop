/** What a page says about the reading it is drawn from: why there is nothing to show, or how old what it shows is. */
import type { Snapshot } from "../../shared/bridge";
import { readTime } from "../../shared/day";
import { useZone } from "../data/hooks";
import { useTrust } from "./trust";
import { Reading } from "../shell/Reading";

/** Null while there is no reason but that it is still being read. `thing`: what the page is about, "任务". */
export function whyNothing(read: Snapshot<unknown>, thing: string): { title: string } | null {
  const code = read.error?.code ?? "";
  if (code === "HTTP_404") return { title: "服务版本旧" };
  if (code === "FORBIDDEN") return { title: `没有权限看${thing}` };
  if (/(^|_)NOT_FOUND$/.test(code)) return { title: `找不到这个${thing}` };
  if (read.freshness === "saved") return { title: "还没读过" };
  if (read.freshness === "failed") return { title: "没读到" };
  return null;
}

/** In place of the page while it has nothing to show. */
export function NothingYet({ read, thing }: { read: Snapshot<unknown>; thing: string }) {
  const why = whyNothing(read, thing);
  return (
    <div role="status" className="appear flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-7 pb-20 text-center">
      {why ? <p className="text-heading">{why.title}</p> : <Reading />}
    </div>
  );
}

/** What is on show is older than what there is: a yellow mark, and how far it goes. */
export const AsOf = ({ words }: { words: string }) => <span role="status" className="flex items-center gap-1.5 whitespace-nowrap text-caption text-text-secondary">
  <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-warning" />{words}</span>;

/** At the top of a page that shows what was read before and could not be read again. */
export function Age({ read }: { read: Snapshot<unknown> }) {
  const zone = useZone(), old = useTrust(read) === "old";
  return old && read.data && read.readAt ? <AsOf words={zone ? `截至 ${readTime(read.readAt, zone)}` : "没读到最新的"} /> : null;
}
