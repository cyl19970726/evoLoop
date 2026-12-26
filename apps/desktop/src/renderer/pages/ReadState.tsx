/** What a page says about the reading it is drawn from: why there is nothing to show, or how old what it shows is. */
import type { Snapshot } from "../../shared/bridge";
import { readTime } from "../../shared/day";
import { useZone } from "../data/hooks";
import { useTrust } from "./trust";

/** Null while there is no reason but that it is still being read. `thing`: what the page is about, "任务". */
export function whyNothing(read: Snapshot<unknown>, thing: string): { title: string; more?: string } | null {
  const code = read.error?.code ?? "";
  if (code === "HTTP_404") return { title: "服务版本旧", more: "这一页要新一点的服务。服务升级以后，这里会自己出来。" };
  if (code === "FORBIDDEN") return { title: `没有权限看${thing}`, more: "现在登录的这个身份看不到。可以让项目所有者开权限，或换一个身份登录。" };
  if (/(^|_)NOT_FOUND$/.test(code)) return { title: `找不到这个${thing}`, more: "它可能删掉了，或者这个身份看不到它。" };
  if (read.freshness === "saved") return { title: "离线", more: "这一页还没有读过，连上以后会自己出来。" };
  if (read.freshness === "failed") return { title: "没读到", more: "过一会儿会自己再试。" };
  return null;
}

/** In place of the page while it has nothing to show. */
export function NothingYet({ read, thing }: { read: Snapshot<unknown>; thing: string }) {
  const why = whyNothing(read, thing);
  return (
    <div role="status" className="appear flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-7 pb-20 text-center">
      {why ? <><p className="text-heading">{why.title}</p>{why.more && <p className="max-w-[420px] text-text-secondary">{why.more}</p>}</> : <p className="text-text-secondary">正在读</p>}
    </div>
  );
}

/** At the top of a page that shows what was read before and could not be read again. */
export function Age({ read }: { read: Snapshot<unknown> }) {
  const zone = useZone(), old = useTrust(read) === "old";
  return old && read.data && read.readAt ? <span role="status" className="text-caption text-warning">{zone ? `内容截至 ${readTime(read.readAt, zone)}` : "没读到最新的"}</span> : null;
}
