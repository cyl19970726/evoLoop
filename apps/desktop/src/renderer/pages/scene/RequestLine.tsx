/** What stands at the foot of 改动 about the pull request, before and after it is opened (board 146). */
import { CircleX } from "lucide-react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { Request } from "./asked";
import { counted, passed, wrongWords } from "./pr-checks";
import { Ring } from "./Ring";

/** How far the checks are, in few words; nothing where the service does not say, or names only some of them. */
function checked({ checks }: OwnSession): string | null {
  if (!checks?.at || checks.more || checks.unread) return null;
  return checks.items.length ? `检查过了 ${checks.items.filter(passed).length} / ${checks.items.length}` : "检查还没开始";
}
/** What stands in the way of merging, as the PR tab says it; nothing where that was not read this time. */
function wrong({ checks }: OwnSession): string | null {
  if (!checks?.at || checks.unread) return null;
  const n = counted(checks);
  return checks.conflict === "conflict" ? "有冲突" : n.failed ? wrongWords(n) : null;
}

const Dot = ({ tone }: { tone: string }) => <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center"><span className={`size-2 rounded-full ${tone}`} /></span>;

export function RequestLine({ request, own }: { request: Request; own: OwnSession }) {
  // Nothing left to commit does not tell that all of it was pushed: that is said only where the service says so, else of the checks, else nothing.
  const count = request.at === "in" ? checked(own) : null, all = request.at === "in" && !!own.checks?.pushed && !own.checks.unread;
  // The green ring only where all of it is in and every check of that passed; anything wrong is red, whether all is in or not.
  const bad = request.at === "in" ? wrong(own) : null, green = all && !bad && !!count && own.checks!.items.length > 0 && own.checks!.items.every(passed);
  if (request.at === "in" && !count && !all && !bad) return null;
  const [sign, words, under] = request.at === "opening" ? [<Dot tone="bg-running" />, own.waitingYou ? "在等你回答" : own.activity === "working" ? "正在推代码" : own.pullRequest?.state === "open" ? "在核对更新没有" : "在核对开好没有", null]
    : request.at === "in" ? bad ? [<Ring mark="red" size={16} />, all ? "都在 PR 里了" : bad, all ? bad : null]
      : all ? [green ? <Ring mark="done" size={16} /> : <Dot tone="bg-idle" />, "都在 PR 里了", count] : [<Dot tone="bg-idle" />, count, null]
    : request.at === "unpushed" ? [<Dot tone="bg-idle" />, "新改的还没推上去", null]
    : request.at === "changed" ? [<Dot tone="bg-idle" />, request.left ? `还有 ${request.files} 个文件没进 PR` : `又改了 ${request.files} 个文件`, request.left ? null : "还没进 PR"]
    // GitHub not answering is not a failure: nobody knows yet.
    : [request.unknown ? <Dot tone="border-[1.5px] border-idle" /> : <CircleX size={16} aria-hidden="true" className="flex-none text-destructive" />,
      request.words, request.unknown ? null : request.stale ? "PR 里还是旧的一版，新改的没丢" : "改动都还在"];
  return (
    <div role="group" aria-label="PR 走到哪" className="flex min-w-0 grow basis-40 items-center gap-2">
      {sign}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="block text-small">{words}</span>
        {under && <span className={`block text-caption ${bad ? "text-destructive" : "text-muted-foreground"}`}>{under}</span>}
      </span>
    </div>
  );
}
