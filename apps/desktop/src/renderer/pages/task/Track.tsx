/** Where the work has got to, always at the head of the page. */
import { since } from "../today/order";
import type { Step } from "./model";

const bar = (step: Step) => step.state === "done" ? "bg-(--role-green)" : step.state === "ahead" ? "bg-selected" : step.tone === "yours" ? "bg-warning" : "bg-(--accent)";
const word = (step: Step) => step.state !== "now" ? "text-muted-foreground" : step.tone === "yours" ? "text-warning" : "text-(--accent)";

export function Track({ steps, now, day }: { steps: Step[]; now: number; day: (at: string) => string }) {
  return (
    <ol aria-label="走到哪一步" className="flex gap-2">
      {steps.map(step => {
        const time = !step.since ? "" : step.state === "now" ? since(step.since, now) : day(step.since);
        return (
          <li key={step.name} aria-current={step.state === "now" ? "step" : undefined} className="flex min-w-0 flex-1 flex-col gap-[7px]">
            <span aria-hidden="true" className={`h-1 rounded-full ${bar(step)}`} />
            <span className="flex items-center gap-2 whitespace-nowrap">
              <b className={step.state === "now" ? "font-semibold" : step.state === "done" ? "font-medium" : "font-medium text-muted-foreground"}>{step.name}</b>
              <span className="sr-only">{step.state === "done" ? "做完了" : step.state === "now" ? "正在这一步" : "还没到"}</span>
              <span className={`min-w-0 truncate text-label ${word(step)}`}>{[step.note, time].filter(Boolean).join("，")}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
