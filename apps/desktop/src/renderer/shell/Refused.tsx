import { Button } from "@evoloop/ui";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useState } from "react";
import { ask, useOperations, useSpace, useZone } from "../data/hooks";
import { clockTime } from "../../shared/day";
import { refusalWords } from "../pages/agent/words";
import { unsureWords } from "../pages/task/kept";
import { useLost } from "../pages/task/send";

/** What the person did, by command. One that is not here is called 操作. */
const names: Partial<Record<string, string>> = { "decision.request.answer": "回答", "session.input.reply": "回复", "session.message.cancel": "撤回消息", "runtime.session.recovery.resume": "“接着做”" };

/** What was not done: a red cross, and the words in the page's own colour. */
const Cross = () => <X size={16} aria-hidden="true" className="h-[1lh] flex-none text-destructive" />;

/**
 * Operations whose answer was lost and that turned out to be refused, and words from a Task's page that did not get through once the page had
 * moved on. The page they were done on may be gone, so this is said below every page.
 */

export function Refused() {
  const { id: spaceId } = useSpace(), zone = useZone(), refused = useOperations().filter(item => item.state === "refused");
  const [lost, seen] = useLost();
  const [open, setOpen] = useState(false);
  // One is said whole. More than one are a line until asked for, so that they never cover what is being done.
  const many = lost.length > 1;
  // Some of them may have got there: the line does not call those unsent, or they would be sent a second time.
  const unsure = lost.some(item => item.line.includes(unsureWords));
  const summed = unsure ? `有 ${lost.length} 段话要你看一下` : `有 ${lost.length} 段写了一半的话没发出去`;
  const notes = lost.map(({ key, line, words }) => (
    <div key={key} role={many ? "listitem" : "alert"} className="flex flex-none items-start gap-3 border-t border-border bg-surface px-4 py-2">
      <div className="min-w-0 flex-1">
        <p className="flex items-start gap-2"><Cross />{line}</p>
        <p className="max-h-24 select-text overflow-y-auto whitespace-pre-wrap break-words">{words}</p>
      </div>
      <Button variant="ghost" size="compact" onClick={() => seen(key)}>知道了</Button>
    </div>
  ));
  return <>{!many ? notes : (
    <div className="flex max-h-[33vh] flex-none flex-col">
      {/* Announced by what stands around the button: a button's own name is its words. */}
      <div role="alert" className="flex-none border-t border-border bg-surface">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-selected">
          <Cross />
          <span className="min-w-0 flex-1">{summed}</span>
          {open ? <ChevronDown size={16} aria-hidden="true" className="flex-none text-muted-foreground" /> : <ChevronUp size={16} aria-hidden="true" className="flex-none text-muted-foreground" />}
        </button>
      </div>
      {open && <div role="list" aria-label={unsure ? "要你看一下的话" : "没发出去的话"} className="flex min-h-0 flex-col overflow-y-auto">{notes}</div>}
    </div>
  )}{refused.map(({ operationId, type, createdAt, error }) => (
    <div key={operationId} role="alert" className="flex items-center gap-3 border-t border-border bg-surface px-4 py-2">
      <Cross />
      <p className="min-w-0 flex-1">
        {zone ? `${clockTime(createdAt, zone)} 的` : ""}{names[type] ?? "操作"}没有成功：{error ? refusalWords(error, "服务没有接受。") : "服务没有接受。"}
      </p>
      <Button variant="ghost" size="compact" onClick={() => void ask("operation.dismiss", { spaceId, operationId })}>知道了</Button>
    </div>
  ))}</>;
}
