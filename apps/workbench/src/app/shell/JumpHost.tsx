// What the shell holds of “跳到”: the two buttons, ⌘K / Ctrl+K, and the place the box mounts. The box itself (dialog, list, lookup)
// loads the first time it is asked for, so the first-load bundle carries only this.
import * as React from "react";
import { Button, Icon, IconButton, cn } from "@evoloop/ui";
import { lazyChunk } from "../chunkLoad";
import { isJumpShortcut, jumpShortcutLabel, onOpenJump, openJump } from "../../features/jump/jumpEvents";

const Box = lazyChunk(() => import("../../features/jump/JumpDialog"), "JumpDialog");

export function JumpHost({ token, projectId }: { token: string; projectId: string }) {
  const [wanted, setWanted] = React.useState(false);
  React.useEffect(() => onOpenJump(() => setWanted(true)), []);
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (isJumpShortcut(event)) { event.preventDefault(); openJump(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return wanted ? <React.Suspense fallback={null}><Box key={JSON.stringify([projectId, token])} token={token} projectId={projectId} /></React.Suspense> : null;
}

/**
 * The shell's way in, under the project at the top of the sidebar (canvas board 外壳): 36px, no fill, a 1px line, a 16px magnifier,
 * 跳到任务、文档 and the shortcut in its own frame. On every page; ⌘K / Ctrl+K and the phone header's magnifier open the same box.
 */
export function JumpButton({ className }: { className?: string }) {
  return <Button type="button" variant="ghost" size="inline" aria-label="跳到任务、文档" aria-keyshortcuts="Control+K Meta+K" onClick={() => openJump()} data-jump-button=""
    className={cn("h-9 w-full justify-start gap-2 border border-border bg-transparent pl-2.5 pr-2 text-label font-normal text-muted-foreground hover:bg-raised hover:text-muted-foreground", className)}>
    <Icon name="search" size={16} /><span className="min-w-0 truncate">跳到任务、文档</span>
    <kbd className="ml-auto rounded-sm border border-line-strong px-1.5 py-px font-numeric text-caption leading-(--leading-body) text-text-secondary">{jumpShortcutLabel()}</kbd>
  </Button>;
}

/** The same way in on the collapsed sidebar: the magnifier alone, 40px like the entries under it. */
export function JumpRailButton() {
  return <IconButton label="跳到任务、文档" icon={<Icon name="search" size={20} />} aria-keyshortcuts="Control+K Meta+K" onClick={() => openJump()} className="size-10" data-jump-button="" />;
}

/** The phone header's way in: the same box. */
export function JumpIconButton() {
  // 44px as MobileE draws the top bar's magnifier; the icon stays 20px.
  return <IconButton label="跳到任务、文档" icon={<Icon name="search" size={20} />} aria-keyshortcuts="Control+K Meta+K" onClick={() => openJump()} className="size-11" data-jump-phone="" />;
}
