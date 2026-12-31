/** The files of 改动, to go to one of them (canvas board 144): beside the diff where there is room, in a button where there is not. */
import { useEffect, useMemo, useRef } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { ChevronDown, CircleHelp } from "lucide-react";
import { shortNames } from "./names";
import { Ring } from "./Ring";

export interface Listed { path: string; added: number; removed: number; unread: boolean; /** Another AI found something in it that is not dealt with. */ wrong?: boolean }

/** What was added and taken out; a side with nothing is not written. */
export function Counts({ added, removed, className = "" }: { added: number; removed: number; className?: string }) {
  return (
    <span className={`flex flex-none gap-1.5 font-mono text-label ${className}`}>
      {!!added && <span className="text-[var(--role-green)]">+{added}</span>}
      {!!removed && <span className="text-destructive">−{removed}</span>}
    </span>
  );
}

const wrongMark = <span className="flex flex-none" title="有挑出来的"><Ring mark="red" size={16} label="有挑出来的" /></span>;
const unreadMark = <span className="flex flex-none" title="没读到"><CircleHelp size={16} aria-label="没读到" className="text-text-secondary" /></span>;

export function FileColumn({ files, at, go }: { files: readonly Listed[]; /** The one on screen. */ at: string | null; go(path: string): void }) {
  const names = useMemo(() => shortNames(files.map(file => file.path)), [files]);
  const lit = useRef<HTMLButtonElement>(null);
  useEffect(() => { lit.current?.scrollIntoView({ block: "nearest" }); }, [at]);
  return (
    <nav aria-label="改了哪些文件" className="flex w-[248px] flex-none flex-col gap-px overflow-y-auto border-r border-border p-2">
      {files.map(file => (
        <button key={file.path} ref={file.path === at ? lit : undefined} type="button" aria-current={file.path === at || undefined} title={file.path} onClick={() => go(file.path)}
          className="selected-mark flex h-8 flex-none items-center gap-2 rounded-md px-2 text-left text-small hover:bg-selected">
          <span className="min-w-0 flex-1 truncate">{names.get(file.path)}</span>
          {file.wrong && wrongMark}
          {file.unread ? unreadMark : <Counts added={file.added} removed={file.removed} />}
        </button>
      ))}
    </nav>
  );
}

export function FileButton({ files, at, go }: { files: readonly Listed[]; at: string | null; go(path: string): void }) {
  const names = useMemo(() => shortNames(files.map(file => file.path)), [files]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex h-8 flex-none items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-small hover:bg-selected">
          {files.length} 个文件<ChevronDown size={16} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[60vh] w-[288px] overflow-y-auto">
        {files.map(file => (
          <DropdownMenuItem key={file.path} aria-current={file.path === at || undefined} title={file.path} onSelect={() => go(file.path)} className={file.path === at ? "bg-selected" : undefined}>
            <span className="min-w-0 flex-1 truncate">{names.get(file.path)}</span>
            {file.wrong && wrongMark}
            {file.unread ? unreadMark : <Counts added={file.added} removed={file.removed} />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
