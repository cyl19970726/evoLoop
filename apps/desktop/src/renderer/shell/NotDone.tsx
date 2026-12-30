/** Something that was not done, or could not be read: a red cross, and the words in the page's own colour. Where no answer came, so that it is not
 * known whether it was done, the warning triangle stands in place of the cross. */
import type { ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";

/** What is said where no answer came to something pressed: the same press again is the same operation. */
export const noAnswer = "没收到回话，再按一次，不会做两遍。";

/** `className` gives the room and the size of the type. With `title` the words keep to one line, and the whole of them is there on the pointer. */
export function NotDone({ unknown = false, title, className = "", children }: { unknown?: boolean | undefined; title?: string | undefined; className?: string; children: ReactNode }) {
  const Icon = unknown ? AlertTriangle : X;
  return (
    <div role="alert" title={title} className={`flex items-start gap-2 ${className}`}>
      <Icon size={14} aria-hidden="true" className={`h-[1lh] flex-none ${unknown ? "text-text-secondary" : "text-destructive"}`} />
      <span className={`min-w-0 flex-1 ${title ? "truncate" : "text-pretty break-keep [overflow-wrap:anywhere]"}`}>{children}</span>
    </div>
  );
}
