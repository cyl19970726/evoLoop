/** What stands at the foot of 改动 about the pull request, before and after it is opened (board 146). */
import { Check, CircleX } from "lucide-react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { Request } from "./asked";
import { passed } from "./pr-checks";

/** How far the checks are, in few words; nothing where the service does not say, or names only some of them. */
function checked({ checks }: OwnSession): { words: string; allPassed: boolean } | null {
  if (!checks?.at || checks.more || checks.unread) return null;
  const total = checks.items.length, good = checks.items.filter(passed).length;
  return { words: total ? `检查过了 ${good} / ${total}` : "检查还没开始", allPassed: total > 0 && good === total };
}

const Dot = ({ tone }: { tone: string }) => <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center"><span className={`size-2 rounded-full ${tone}`} /></span>;

export function RequestLine({ request, own }: { request: Request; own: OwnSession }) {
  // Nothing left to commit does not tell that all of it was pushed, and the service does not say: of the checks only, then, and else nothing.
  const check = request.at === "in" ? checked(own) : null;
  if (request.at === "in" && !check) return null;
  const checkSign = check?.allPassed ? <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center rounded-full border-[1.5px] border-current text-[var(--role-green)]">
    <Check size={12} />
  </span> : <Dot tone="bg-idle" />;
  const [sign, words, under] = request.at === "opening" ? [<Dot tone="bg-running" />, own.waitingYou ? "在等你回答" : own.activity === "working" ? "正在推代码" : own.pullRequest?.state === "open" ? "在核对更新没有" : "在核对开好没有", null]
    : request.at === "in" ? [checkSign, check?.words, null]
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
