import { Button } from "@evoloop/ui";
import { ask, useOperations, useSpace } from "../data/hooks";
import { refusalWords } from "../pages/agent/words";
import { useLost } from "../pages/task/send";

/** What the person did, by command. One that is not here is called 操作. */
const names: Partial<Record<string, string>> = { "decision.request.answer": "回答", "session.input.reply": "回复", "session.message.cancel": "撤回消息", "runtime.session.recovery.resume": "“让它接着做”" };

/**
 * Operations whose answer was lost and that turned out to be refused, and words from a Task's page that did not get through once the page had
 * moved on. The page they were done on may be gone, so this is said below every page.
 */
export function Refused() {
  const { id: spaceId } = useSpace(), refused = useOperations().filter(item => item.state === "refused");
  const [lost, seen] = useLost();
  return <>{lost.map(({ key, line, words }) => (
    <div key={key} role="alert" className="flex items-start gap-3 border-t border-border bg-surface px-4 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-destructive">{line}</p>
        <p className="max-h-24 select-text overflow-y-auto whitespace-pre-wrap break-words">{words}</p>
      </div>
      <Button variant="ghost" size="compact" onClick={() => seen(key)}>知道了</Button>
    </div>
  ))}{refused.map(({ operationId, type, createdAt, error }) => (
    <div key={operationId} role="alert" className="flex items-center gap-3 border-t border-border bg-surface px-4 py-2">
      <p className="min-w-0 flex-1 text-destructive">
        {new Date(createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 的{names[type] ?? "操作"}没有成功：{error ? refusalWords(error, "服务没有接受。") : "服务没有接受。"}
      </p>
      <Button variant="ghost" size="compact" onClick={() => void ask("operation.dismiss", { spaceId, operationId })}>知道了</Button>
    </div>
  ))}</>;
}
