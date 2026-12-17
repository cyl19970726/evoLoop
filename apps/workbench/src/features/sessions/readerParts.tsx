/** Pieces every tab of the reading column shares. */
import type { ReactNode } from "react";
import { cn } from "@evoloop/ui";

export const readingWidth = (wide: boolean) => cn("mx-auto w-full", wide ? "max-w-[860px]" : "max-w-[760px]");

export function SubHead({ children }: { children: ReactNode }) {
  return <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-5 py-2 text-small text-text-secondary" data-reader-subhead="">{children}</div>;
}
