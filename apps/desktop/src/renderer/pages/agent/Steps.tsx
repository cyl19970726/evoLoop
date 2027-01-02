/** What it did: a group of steps and each step, in a conversation's rows and in how a review was gone about (scene/ReviewSteps.tsx). */
import { useContext } from "react";
import { Check, ChevronRight, CircleHelp, FileText, X } from "lucide-react";
import { OpenFile, useStepActions } from "./context";
import { FileButton, Markdown } from "./Markdown";
import { Elapsed, timed } from "./Running";
import { duration, failed, groupSummary, listedFiles, nothingFound, patchTrouble, stepKind, stepTarget, stepVerbs, type Row, type Step } from "./rows";

export const quietButton = "rounded-sm px-1 text-foreground hover:underline";

/** `title`: said in place of the summary, as the one step at work in a review. */
export function Group({ row, title }: { row: Pick<Extract<Row, { kind: "group" }>, "id" | "steps" | "running" | "cut" | "open">; title?: string | undefined }) {
  const { toggle, copy } = useStepActions();
  const { words, failures } = groupSummary(row.steps, row.running, row.cut, copy);
  return (
    <div className="flex flex-col items-start gap-1 py-1">
      <button type="button" aria-expanded={row.open} onClick={() => toggle(row.id)}
        className="group/steps flex min-h-8 max-w-full items-center gap-1.5 rounded-sm text-left text-label text-muted-foreground hover:text-foreground">
        <span className="min-w-0 truncate">{title ?? words}</span>
        {/* Not red: mostly it only looked for something that is not there. Red is for a Turn that did not get done. */}
        {failures > 0 && <span className="-ml-1.5 flex-none">，{failures} 步没成</span>}
        <ChevronRight size={16} aria-hidden="true" className={`flex-none transition-transform duration-150 ${row.open ? "rotate-90" : ""}`} />
      </button>
    </div>
  );
}

function mark(step: Step) {
  if (step.state === "running") return { node: <span className="size-[7px] rounded-full bg-running" />, word: "进行中" };
  if (failed(step)) return { node: <X size={16} className="text-text-secondary" />, word: "失败" };
  if (step.state === "unknown" || step.state === "interrupted") return { node: <CircleHelp size={16} className="text-text-secondary" />, word: "结果未确认" };
  if (nothingFound(step)) return { node: <Check size={16} className="text-text-secondary" />, word: "没找到" };
  return { node: <Check size={16} className="text-(--role-green)" />, word: "完成" };
}

/** `note`: said at the end of its line, as where a review was broken off. */
export function StepRow({ row, note }: { row: Pick<Extract<Row, { kind: "step" }>, "id" | "step" | "open" | "detail" | "live" | "last" | "sessionKey">; note?: string | undefined }) {
  const { toggle, readDetail, copy } = useStepActions();
  const { step } = row, kind = stepKind(step), state = mark(step), thought = step.kind === "reasoning", openFile = useContext(OpenFile);
  const files = listedFiles(step), trouble = patchTrouble(step);
  const openable = thought || !!files?.length || step.kind === "tool" && step.detailAvailable;
  const onToggle = () => {
    if (!row.open && step.kind === "tool" && !files?.length && !row.detail) readDetail(row.sessionKey, step);
    toggle(row.id);
  };
  const verb = copy && kind === "edit" ? "在副本里改" : stepVerbs[kind];
  const trail = (
    <>
      {trouble && <span className="flex-none text-caption text-destructive">{trouble}</span>}
      {step.kind === "tool" && kind === "command" && step.changeTotals && <span className="flex-none text-caption text-muted-foreground">改了 {step.changeTotals.files} 个文件</span>}
      {step.kind === "tool" && !!step.changeTotals && !!(step.changeTotals.added || step.changeTotals.removed) && <span className="flex-none text-caption">{!!step.changeTotals.added && <span className="text-(--role-green)">+{step.changeTotals.added}</span>} {!!step.changeTotals.removed && <span className="text-destructive">−{step.changeTotals.removed}</span>}</span>}
      {nothingFound(step) ? <span className="flex-none text-caption text-muted-foreground">没找到</span>
        : step.kind === "tool" && step.exitCode !== null && step.exitCode !== 0 && <span className="flex-none text-caption text-destructive">退出码 {step.exitCode}</span>}
      {step.kind === "tool" && step.durationMs !== null && <span className="flex-none text-caption text-muted-foreground">{duration(step.durationMs)}</span>}
      {row.live && timed(step) && <Elapsed since={step.occurredAt} />}
      {note && <span className="flex-none text-caption font-semibold">{note}</span>}
      {openable ? <ChevronRight size={16} aria-hidden="true" className={`flex-none text-muted-foreground transition-transform duration-150 ${row.open ? "rotate-90" : ""}`} /> : <span className="w-4 flex-none" />}
    </>
  );
  const line = (
    <>
      <span aria-hidden="true" className="flex w-4 flex-none justify-center">{state.node}</span>
      <span className="sr-only">{state.word}：</span>
      <span className="flex-none text-muted-foreground">{verb}</span>
      <span className={`min-w-0 flex-1 truncate ${thought ? "text-text-secondary" : "font-mono text-foreground"}`}>{stepTarget(step)}</span>
      {trail}
    </>
  );
  // A step of one file, where it can be opened: its name is pressed for itself, and anywhere else on the line unfolds the step.
  const only = openFile && files?.length === 1 && files[0]!.path ? files[0]! : null, path = only && (only.movedTo ?? only.path!);
  return (
    <div className={`ml-[7px] border-l border-border pl-3 ${row.last ? "mb-1.5" : ""}`}>
      {path
        // Side by side, never a button in a button: the one that unfolds lies under the line, and only the name is above it.
        ? <div className="relative flex h-8 items-center gap-2.5 rounded-md px-2 text-label hover:bg-selected">
          <button type="button" aria-expanded={row.open} aria-label={`${state.word}：${verb} 1 个文件`} onClick={onToggle} className="absolute inset-0 rounded-md" />
          <span aria-hidden="true" className="pointer-events-none relative flex w-4 flex-none justify-center">{state.node}</span>
          <span aria-hidden="true" className="pointer-events-none relative flex-none text-muted-foreground">{verb}</span>
          <span className="pointer-events-none relative min-w-0 flex-1 truncate">
            <FileButton onClick={() => openFile!(path)} className="pointer-events-auto font-mono">{path.slice(path.lastIndexOf("/") + 1)}</FileButton>
          </span>
          <span className="pointer-events-none relative flex flex-none items-center gap-2.5">{trail}</span>
        </div>
        : openable
          ? <button type="button" aria-expanded={row.open} onClick={onToggle} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-label hover:bg-selected">{line}</button>
          : <div className="flex h-8 items-center gap-2.5 px-2 text-label">{line}</div>}
      {row.open && <div className="appear pb-2 pl-[30px] pr-2">
        {thought ? <div className="text-label leading-6 text-text-secondary"><Markdown source={step.body} /></div>
          : files?.length ? <ul className="overflow-hidden rounded-lg border border-border">
            {files.map((file, index) => {
              const said = <>
                <FileText size={16} aria-hidden="true" className="flex-none text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono group-hover/file:underline">{file.path ?? "项目外的文件"}</span>
                {!!file.added && <span className="flex-none text-caption text-(--role-green)">+{file.added}</span>}{!!file.removed && <span className="flex-none text-caption text-destructive">−{file.removed}</span>}
              </>;
              const line = "flex w-full items-center gap-2 px-3 py-1.5 text-left text-label";
              return <li key={index} className="border-t border-border first:border-t-0">
                {openFile ? <button type="button" onClick={() => openFile(file.movedTo ?? file.path)} className={`group/file underline-offset-4 hover:bg-selected ${line}`}>{said}</button> : <div className={line}>{said}</div>}
              </li>;
            })}
          </ul>
          : <Detail row={row} />}
      </div>}
    </div>
  );
}

function Detail({ row }: { row: Pick<Extract<Row, { kind: "step" }>, "step" | "detail" | "sessionKey"> }) {
  const { readDetail } = useStepActions();
  const detail = row.detail;
  if (!detail || detail.state === "loading") return <p role="status" className="text-label text-text-secondary">正在读</p>;
  if (detail.state === "failed") return (
    <p role="alert" className="flex items-center gap-2 text-label text-text-secondary">{detail.message}
      <button type="button" className={quietButton} onClick={() => readDetail(row.sessionKey, row.step)}>重试</button></p>
  );
  const block = (title: string, body: string, tone = "text-foreground") => (
    <figure className="overflow-hidden rounded-lg border border-border bg-field">
      <figcaption className="border-b border-border px-3 py-1 text-caption text-muted-foreground">{title}</figcaption>
      <pre tabIndex={0} className={`max-h-[240px] select-text overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-caption leading-6 [overflow-wrap:anywhere] ${tone}`}>{body}</pre>
    </figure>
  );
  return (
    <div className="flex flex-col gap-2">
      {detail.input !== null && block("输入", detail.input)}
      {detail.output !== null && block("输出", detail.output)}
      {detail.error !== null && block("错误", detail.error, "text-destructive")}
    </div>
  );
}
