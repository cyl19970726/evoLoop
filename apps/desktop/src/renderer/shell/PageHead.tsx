import type { ReactNode } from "react";
import { LineIcon } from "./icons";

/** The 48px line at the top of the middle: what this is, how it is, and on the right what can be done. It also moves the window. */
export function PageHead({ title, back, children, actions }: { title: string; /** For a page opened from another one: its name, and the way back. */ back?: { name: string; go: () => void }; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="window-drag flex h-12 flex-none items-center gap-3 border-b border-border px-5">
      {back && <div className="flex min-w-0 flex-none items-center gap-2 text-text-secondary">
        <button type="button" aria-label={`回到${back.name}`} onClick={back.go} className="window-still -ml-2 flex h-8 max-w-[240px] items-center gap-1.5 rounded-md px-2 transition-colors duration-150 hover:bg-selected hover:text-foreground">
          <LineIcon name="back" /><span className="truncate">{back.name}</span>
        </button>
        <span aria-hidden="true" className="text-muted-foreground">/</span>
      </div>}
      <h1 className="truncate font-semibold">{title}</h1>
      <div className="flex min-w-0 flex-1 items-center gap-2 text-label text-text-secondary">{children}</div>
      {actions && <div className="window-still flex flex-none items-center gap-1">{actions}</div>}
    </header>
  );
}
