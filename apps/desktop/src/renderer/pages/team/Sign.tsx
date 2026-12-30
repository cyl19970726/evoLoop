/** The marks of 能力 and the words for each: in the table, on one ability opened and beside an agent they are the same. */
import { Check, X } from "lucide-react";
import type { Mark } from "../../../shared/abilities";

export const marks: ReadonlyArray<readonly [Mark, string]> = [["can", "试过，会"], ["untried", "还没试"], ["cannot", "试过，不会"], ["missing", "要用，没有"]];
/** Those that are drawn as the dot is. */
export const dotted: typeof marks = [["unsure", "说不准有没有"], ["off", "写明不用"]];
export const markWords = Object.fromEntries([...marks, ...dotted]) as Record<Mark, string>;
/** Of the dot, where nothing is known of somebody: not that it is of no use to them. */
export const unsaid = "没说要不要用";

/** `mark` null: the dot. */
export function Sign({ mark }: { mark: Mark | null }) {
  if (!mark || mark === "unsure" || mark === "off") return <span aria-hidden="true" className="size-1 rounded-full bg-line-strong" />;
  if (mark === "can") return <Check size={16} aria-hidden="true" className="text-(--role-green)" />;
  if (mark === "untried") return <span aria-hidden="true" className="size-[11px] rounded-full border-[1.5px] border-muted-foreground" />;
  if (mark === "cannot") return <X size={14} aria-hidden="true" className="text-muted-foreground" />;
  return <span aria-hidden="true" className="flex h-[26px] w-[30px] items-center justify-center rounded-[5px] bg-destructive/20 text-destructive"><X size={14} /></span>;
}
