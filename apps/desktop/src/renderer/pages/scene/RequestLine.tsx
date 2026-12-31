/** What stands at the foot of 改动 about the pull request, before and after it is opened (board 146). */
import { CircleX } from "lucide-react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { Request } from "./asked";

/** Not in the contract yet: a service that reads the pull request's checks says them here. */
interface Checks { at: string | null; items: Array<{ status: string }>; more: number; unread?: true }

/** How far the checks are, in few words; nothing where the service does not say, or names only some of them. */
function checked(own: OwnSession): string | null {
  const checks = (own as OwnSession & { checks?: Checks }).checks;
  if (!checks?.at || checks.more || checks.unread) return null;
  const passed = checks.items.filter(item => item.status === "success" || item.status === "skipped").length;
  return checks.items.length ? `检查过了 ${passed} / ${checks.items.length}` : "检查还没开始";
}

const Dot = ({ tone }: { tone: string }) => <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center"><span className={`size-2 rounded-full ${tone}`} /></span>;

export function RequestLine({ request, own }: { request: Request; own: OwnSession }) {
  // Nothing left to commit does not tell that all of it was pushed, and the service does not say: of the checks only, then, and else nothing.
  const count = request.at === "in" ? checked(own) : null;
  if (request.at === "in" && !count) return null;
  const [sign, words, under] = request.at === "opening" ? [<Dot tone="bg-running" />, own.waitingYou ? "在等你回答" : own.activity === "working" ? "正在推代码" : own.pullRequest?.state === "open" ? "在核对更新没有" : "在核对开好没有", null]
    : request.at === "in" ? [<Dot tone="bg-idle" />, count, null]
    : request.at === "changed" ? [<Dot tone="bg-idle" />, request.left ? `还有 ${request.files} 个文件没进 PR` : `又改了 ${request.files} 个文件`, request.left ? null : "还没进 PR"]
    // GitHub not answering is not a failure: nobody knows yet.
    : [request.unknown ? <Dot tone="border-[1.5px] border-idle" /> : <CircleX size={16} aria-hidden="true" className="flex-none text-destructive" />,
      request.words, request.unknown ? null : request.stale ? "PR 里还是旧的一版，新改的没丢" : "改动都还在"];
  return (
    <div role="group" aria-label="PR 走到哪" className="flex min-w-0 grow basis-40 items-center gap-2">
      {sign}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="block text-small">{words}</span>
        {under && <span className="block text-caption text-muted-foreground">{under}</span>}
      </span>
    </div>
  );
}
