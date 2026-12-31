/** What the card of a stop says under its title: what was done, where it stopped and what is left, by what the agent had listed itself. */
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { isDrawing } from "./drawn";
import { planOf } from "./plan";
import { namedCommand } from "../scene/command-name";
import { failed, filesOf, killed, stepKind, unfinished, type Step, type StepKind } from "./rows";

/** Where it stopped, in a sentence round the name of a file. */
export interface Place { before: string; file: string | null; after: string }
/** `here` with no words: where it stopped is all there is to say, as where it had listed nothing. */
export interface StopLine { state: "done" | "here" | "left"; words: string; at: Place | null }

const verbs: Record<StepKind, [verb: string, what: string]> = { read: ["读", "文件"], search: ["查", "文件"], edit: ["改", "文件"], command: ["跑", "一条命令"], web: ["搜", "网页"], tool: ["用", "一个工具"], thought: ["想", "下一步"] };

const nameOf = (path: string): string => { const name = path.replace(/\/+$/, "").split("/").at(-1)!; return name === "." || name === ".." ? "" : name; };
/** The file a step was at, by its name only, and how many there were. */
function fileOf(step: Step, kind: StepKind): { name: string; count: number } {
  if (step.kind !== "tool") return { name: "", count: 0 };
  const paths = kind === "edit" ? filesOf(step) : kind === "read" || kind === "search" ? [...step.summary.matchAll(/(?:Read file|List files in|Search in) ([^,]+)/g)].map(match => match[1]!) : [];
  return { name: paths.map(nameOf).find(Boolean) ?? "", count: Math.max(paths.length, kind === "edit" ? step.changeTotals?.files ?? 0 : 0) };
}

/** `entry`: what it was at when it stopped. A command is told as the terminal's list calls it, not as typed (board 148). `byYou`: they pressed
 * "停下", and a command that ran is not said here to have failed; the line of its steps still counts it. */
export function stoppedAt(entry: WorkspaceEntry | null, byYou = false): Place | null {
  if (!entry) return null;
  if (entry.kind === "message") return { before: "停在写回答", file: null, after: "" };
  if (isDrawing(entry)) return { before: entry.state === "failed" ? "停在画图，没成" : entry.state === "completed" || entry.media?.length ? "停在画完一张图以后" : entry.state === "running" ? "停在画图，没画完" : "停在画图", file: null, after: "" };
  if (entry.kind !== "tool") return { before: "停在想下一步", file: null, after: "" };
  const kind = stepKind(entry), [verb, what] = verbs[kind], { name, count } = fileOf(entry, kind);
  // Stopped while the change was still being written: nothing of it went in.
  if (entry.onlyWritten) return { before: `停在${verb}${name ? "" : what}`, file: name || null, after: `${name && count > 1 ? ` 等 ${count} 个` : ""}，还没改上` };
  // A command of its own that did not succeed was over all the same: after their own stop it is only said to be over.
  const bad = failed(entry) && !(byYou && kind === "command" && entry.state !== "declined" && !killed(entry));
  const typed = kind === "command" ? entry.commandStart?.replaceAll("\n", "\t") ?? entry.preview ?? "" : "", command = typed.trim() ? namedCommand(typed) : null;
  if (command) {
    const over = !bad && !unfinished(entry), tail = over ? "以后" : bad && !killed(entry) ? "，没成" : "，没跑完";
    // A name in words reads on from "停在" (all the tests are a thing, which is run); words as typed stand apart, as a file's name does.
    return command.mono ? { before: `停在跑${over ? "完" : ""}`, file: command.name, after: over ? ` ${tail}` : tail }
      : { before: `停在${command.name === "全部测试" ? "跑" : ""}${command.name}`, file: null, after: tail };
  }
  const more = name && count > 1 ? ` 等 ${count} 个` : "", over = !bad && !unfinished(entry);
  const tail = bad && !killed(entry) ? "，没成" : over ? " 以后" : kind === "edit" ? "，可能只改了一半" : kind === "command" ? "，没跑完" : kind === "tool" ? "，没用完" : "";
  return { before: `停在${verb}${over ? "完" : ""}${name ? "" : what}`, file: name || null, after: more + (name ? tail : tail.trimStart()) };
}

/** `plan`: what it had listed, null for nothing. Without a list only where it stopped is said: what it last wrote stands above already, and what is left is not made up. */
export function stopLines(plan: string | null, at: Place | null): StopLine[] {
  const steps = plan === null ? [] : planOf(plan).steps;
  if (!steps.length) return at ? [{ state: "here", words: "", at }] : [];
  const marked = steps.findIndex(step => step.state === "inProgress"), here = marked < 0 ? steps.findIndex(step => step.state !== "completed") : marked;
  const lines = steps.map((step, index): StopLine => index === here ? { state: "here", words: step.words, at } : { state: step.state === "completed" ? "done" : "left", words: step.words, at: null });
  return here < 0 && at ? [...lines, { state: "here", words: "", at }] : lines;
}
