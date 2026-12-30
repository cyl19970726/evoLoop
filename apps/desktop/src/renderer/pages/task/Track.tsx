/** Where the work has got to: at the head of the page, and down the side of one spread over the window. */
import { Check } from "lucide-react";
import { since } from "../today/order";
import type { Step } from "./model";

/** The step it is at. Grey: somebody else is waited for, or nobody is at it. */
const going = { fill: "bg-(--accent)", text: "text-(--accent)" }, nobody = { fill: "bg-muted-foreground", text: "text-text-secondary" }, now: Record<Step["tone"], typeof going> = {
  yours: { fill: "bg-warning", text: "text-warning" }, working: going, idle: nobody, still: nobody,
};
const bar = (step: Step) => step.state === "done" ? "bg-(--role-green)" : step.state === "ahead" ? "bg-selected" : now[step.tone].fill;
const word = (step: Step) => step.state !== "now" ? "text-muted-foreground" : now[step.tone].text;

const dot = (step: Step) => step.state === "now" ? now[step.tone].fill : "border border-line-strong";
const stands = (step: Step) => step.state === "done" ? "做完了" : step.state === "now" ? "正在这一步" : "还没到";

export function Track({ steps, now, day, down = false }: { steps: Step[]; now: number; day: (at: string) => string; down?: boolean }) {
  const said = (step: Step) => [step.note, !step.since ? "" : step.state === "now" ? since(step.since, now) : day(step.since)].filter(Boolean).join("，");
  if (down) return (
    <ol className="flex flex-col">
      {steps.map((step, index) => (
        <li key={step.name} aria-current={step.state === "now" ? "step" : undefined} className="flex gap-2.5">
          <span aria-hidden="true" className="flex w-3.5 flex-none flex-col items-center pt-[3px]">
            {step.state === "done" ? <Check size={14} className="flex-none text-(--role-green)" /> : <span className={`mt-[3px] size-2.5 flex-none rounded-full ${dot(step)}`} />}
            {index < steps.length - 1 && <span className={`mt-1 w-px flex-1 ${step.state === "done" ? "bg-(--role-green)" : "bg-border"}`} />}
          </span>
          <span className="flex min-w-0 flex-col pb-2.5">
            <b className={step.state === "ahead" ? "font-medium text-muted-foreground" : "font-semibold"}>{step.name}</b>
            <span className="sr-only">{stands(step)}</span>
            {said(step) && <span className={`text-label [overflow-wrap:anywhere] ${word(step)}`}>{said(step)}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
  return (
    <ol aria-label="走到哪一步" className="flex gap-2">
      {steps.map(step => (
          <li key={step.name} aria-current={step.state === "now" ? "step" : undefined} className="flex min-w-0 flex-1 flex-col gap-[7px]">
            <span aria-hidden="true" className={`h-1 rounded-full ${bar(step)}`} />
            <span className="flex items-center gap-2 whitespace-nowrap">
              <b className={step.state === "now" ? "font-semibold" : step.state === "done" ? "font-medium" : "font-medium text-muted-foreground"}>{step.name}</b>
              <span className="sr-only">{stands(step)}</span>
              {/* Cut off where it does not fit: the whole of it for the pointer resting on it. */}
              <span title={said(step) || undefined} className={`min-w-0 truncate text-label ${word(step)}`}>{said(step)}</span>
            </span>
          </li>
      ))}
    </ol>
  );
}
