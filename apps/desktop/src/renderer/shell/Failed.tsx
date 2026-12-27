/** Something that was not done, or could not be read: a red cross, and the words in the page's own colour. */
import type { ReactNode } from "react";
import { X } from "lucide-react";

/** `className` gives the room and the size of the type. */
export function Failed({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <div role="alert" className={`flex items-start gap-2 ${className}`}>
      <X size={14} aria-hidden="true" className="h-[1lh] flex-none text-destructive" />
      <span className="min-w-0 flex-1 text-pretty break-keep [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}
