import type { ReactNode } from "react";

/** The 48px line at the top of the middle: what this is, how it is, and on the right what can be done. It also moves the window. */
export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="window-drag flex h-12 flex-none items-center gap-3 border-b border-border px-5">
      <h1 className="truncate font-semibold">{title}</h1>
      <div className="flex min-w-0 flex-1 items-center gap-2 text-label text-text-secondary">{children}</div>
      {actions && <div className="window-still flex flex-none items-center gap-1">{actions}</div>}
    </header>
  );
}
