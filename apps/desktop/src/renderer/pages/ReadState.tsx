/** What a page says about the reading it is drawn from: why there is nothing to show, or how old what it shows is. */
import type { Snapshot } from "../../shared/bridge";
import type { ResourceRef } from "../../shared/resources";
import { readTime } from "../../shared/day";
import { ask, useSpace, useZone } from "../data/hooks";
import { Button } from "@evoloop/ui";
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

/** In place of the page while it has nothing to show. `again`: what it is drawn from, to be read once more where the reading failed. */
export function NothingYet({ read, thing, again }: { read: Snapshot<unknown>; thing: string; again?: ResourceRef[] }) {
  const why = whyNothing(read, thing), { id: spaceId } = useSpace();
  // The other reasons are not helped by asking once more: no permission, nothing there, a service too old.
  const failed = why && read.freshness === "failed" && why.title === "没读到";
  return (
    <div role="status" className="appear flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-7 pb-20 text-center">
      {why ? <p className="text-heading">{why.title}</p> : <Reading />}
      {failed && again && <Button variant="secondary" size="compact" onClick={() => again.forEach(ref => void ask("resource.refresh", { spaceId, ref }))}>重试</Button>}
    </div>
  );
}

/** What is on show is older than what there is: a grey mark, and how far it goes. */
export const AsOf = ({ words }: { words: string }) => <span role="status" className="flex items-center gap-1.5 whitespace-nowrap text-caption text-text-secondary">
  <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-muted-foreground" />{words}</span>;

/** At the top of a page that shows what was read before and could not be read again. */
export function Age({ read }: { read: Snapshot<unknown> }) {
  const zone = useZone(), old = useTrust(read) === "old";
  return old && read.data && read.readAt ? <AsOf words={zone ? `截至 ${readTime(read.readAt, zone)}` : "没读到最新的"} /> : null;
}
