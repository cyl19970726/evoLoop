import * as React from "react";
import { Badge, Dialog, DialogContent, DialogDescription, DialogTitle, Input, ListRow, cn } from "@evoloop/ui";
import { jumpHint, parseJumpInput, type JumpTitleResult, type JumpMatch } from "@evoloop/contracts/object-jump";
import { api, errorText } from "../../shared/api";
import { navigate } from "../../shared/navigation";
import { onOpenJump, takePendingJump } from "./jumpEvents";
import { JumpTitleGroup } from "./JumpTitleGroup";
import { jumpKindLabel } from "./jumpAddress";

type Answer =
  | { phase: "idle" }
  | { phase: "loading" }
  /** No request was made, or the service found nothing: the sentence to show. */
  | { phase: "message"; text: string }
  | { phase: "titles"; result: JumpTitleResult }
  | { phase: "choose"; matches: JumpMatch[]; truncated: boolean }
  | { phase: "error"; text: string };

export function JumpDialog({ token, projectId }: { token: string; projectId: string }) {
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState("");
  const [answer, setAnswer] = React.useState<Answer>({ phase: "idle" });
  const [active, setActive] = React.useState(0);
  const client = React.useMemo(() => api(token), [token]);
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const restoreFocus = React.useRef(true);
  const inFlight = React.useRef<AbortController | null>(null);
  const enterPending = React.useRef(false);
  const pickedTitle = React.useRef(false);
  const listId = React.useId();
  const value = text.trim();
  const inputKind = parseJumpInput(value).kind;
  const byTitle = !!value && (inputKind === "invalid" || inputKind === "short");
  const go = React.useCallback((match: JumpMatch) => {
    restoreFocus.current = false; setOpen(false); navigate(match.href);
  }, []);

  React.useEffect(() => {
    const show = (initial: string, from: HTMLElement | null) => {
      takePendingJump();
      returnFocus.current = from; restoreFocus.current = true;
      inFlight.current?.abort(); enterPending.current = false; pickedTitle.current = false;
      setText(initial); setAnswer({ phase: "idle" }); setActive(0); setOpen(true);
    };
    const waiting = takePendingJump();
    if (waiting) show(waiting.initial, waiting.from);
    return onOpenJump(show);
  }, []);
  React.useEffect(() => { if (!open) inFlight.current?.abort(); }, [open]);
  React.useEffect(() => () => inFlight.current?.abort(), []);

  React.useEffect(() => {
    if (!open || !value) return;
    const controller = inFlight.current = new AbortController();
    const timer = window.setTimeout(async () => {
      if (controller.signal.aborted) return;
      setAnswer({ phase: "loading" });
      try {
        const result = await client.jumpTitles(projectId, value, controller.signal);
        if (controller.signal.aborted) return;
        const first = result.matches[0];
        if (enterPending.current && first) go(first);
        else if (first) setAnswer({ phase: "titles", result });
        else setAnswer({ phase: "message", text: `没有找到标题里带“${value}”的任务或文档。${inputKind === "short" ? "按编号跳转至少要 8 位。" : !byTitle ? "按回车可按编号或 PR 号跳转。" : ""}` });
      } catch (cause) {
        if (!controller.signal.aborted) setAnswer({ phase: "error", text: `没能查找：${errorText(cause)}` });
      }
    }, 150);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, projectId, open, value, byTitle, inputKind, go]);
  async function submit() {
    if (!value) { setAnswer({ phase: "message", text: "输入标题里的字，或粘贴编号、PR 号。" }); return; }
    inFlight.current?.abort();
    const controller = inFlight.current = new AbortController();
    setAnswer({ phase: "loading" });
    try {
      const result = await client.jump(projectId, value, controller.signal);
      if (controller.signal.aborted) return;
      if (result.matches.length === 0) setAnswer({ phase: "message", text: jumpHint.none(value) });
      else if (result.matches.length === 1) go(result.matches[0]!);
      else { setActive(0); setAnswer({ phase: "choose", matches: result.matches, truncated: result.truncated }); }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setAnswer({ phase: "error", text: `没能查找：${errorText(cause)}` });
    }
  }
  const matches = answer.phase === "titles" ? answer.result.matches : answer.phase === "choose" ? answer.matches : [];
  const choosing = matches.length > 0;
  const tasks = answer.phase === "titles" ? answer.result.matches.filter(hit => hit.kind === "task") : [];
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (choosing && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const next = (active + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
      pickedTitle.current = true;
      setActive(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (choosing && (answer.phase === "choose" || byTitle || pickedTitle.current)) go(matches[active]!);
      else if (byTitle) enterPending.current = true;
      else void submit();
    }
  };
  const optionId = (index: number) => `${listId}-option-${index}`;
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogContent data-jump="" className="top-[8dvh] max-h-[84dvh] translate-y-0 gap-2 overflow-hidden p-3 compact:top-[14dvh] compact:w-[min(560px,calc(100vw-32px))]" onCloseAutoFocus={event => {
      event.preventDefault();
      if (!restoreFocus.current) return;
      const target = returnFocus.current?.isConnected ? returnFocus.current : document.getElementById("workspace-main");
      target?.focus({ preventScroll: true });
    }}>
      <DialogTitle className="sr-only">跳到</DialogTitle>
      <DialogDescription className="sr-only">输入任务或文档标题里的字，用上下键选择，回车打开。也可以粘贴编号或 PR 号。</DialogDescription>
      <Input autoFocus role="combobox" aria-label="跳到任务、文档：标题、编号或 PR 号" aria-autocomplete="list" aria-expanded={choosing} aria-controls={listId}
        aria-activedescendant={choosing ? optionId(active) : undefined} placeholder="搜索标题，或粘贴编号、PR 号" maxLength={200} autoComplete="off" spellCheck={false}
        value={text} onChange={event => { const next = event.target.value;
          if (value !== next.trim()) { inFlight.current?.abort(); enterPending.current = false; pickedTitle.current = false; setActive(0); setAnswer({ phase: "idle" }); }
          setText(next); }} onKeyDown={onKeyDown} className="pr-14 pl-3" />
      <div aria-live="polite" role="status" className={cn("min-h-5 text-small text-text-secondary", (answer.phase === "idle" || answer.phase === "titles") && "sr-only")}>
        {answer.phase === "loading" ? "正在查找…" : answer.phase === "message" || answer.phase === "error" ? answer.text
          : answer.phase === "titles" ? `找到 ${answer.result.counts.task} 项任务、${answer.result.counts.document} 份文档`
          : answer.phase === "choose" ? `有 ${answer.matches.length}${answer.truncated ? " 个以上" : " 个"}对象，用上下键选，回车打开` : answer.phase === "idle" ? "按回车查找" : ""}
      </div>
      <div id={listId} role="listbox" aria-label="匹配的对象" hidden={!choosing} className="min-h-0 overflow-y-auto">
        {answer.phase === "titles" && <>
          <JumpTitleGroup kind="task" matches={tasks} total={answer.result.counts.task} offset={0} active={active} listId={listId} query={value} select={setActive} go={go} />
          <JumpTitleGroup kind="document" matches={answer.result.matches.filter(hit => hit.kind === "document")} total={answer.result.counts.document} offset={tasks.length} active={active} listId={listId} query={value} select={setActive} go={go} />
        </>}
        {answer.phase === "choose" && answer.matches.map((match, index) => <div key={`${match.kind}:${match.id}`} id={optionId(index)} role="option" aria-selected={index === active}
          onMouseMove={() => setActive(index)} onClick={() => go(match)} className="cursor-pointer">
          <ListRow selected={index === active} leading={<Badge className="w-10 justify-start">{jumpKindLabel(match.kind)}</Badge>} title={match.title} meta={match.id.slice(0, 8)} />
        </div>)}
      </div>
      {choosing && <p className="m-0 border-t border-border px-2 pt-2 text-caption text-muted-foreground">↑ ↓ 选择 · 回车打开</p>}
    </DialogContent>
  </Dialog>;
}
