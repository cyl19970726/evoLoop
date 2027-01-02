/** Before one's own session is ended (canvas board DevEnd): what is still standing, and what becomes of the changes. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Clock, FileDiff, FolderGit2, GitBranch, GitCommitHorizontal, GitPullRequest, LoaderCircle, MessageSquare, Minus, RotateCw, Server, SquareTerminal, Trash2, X, type LucideIcon } from "lucide-react";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogTitle } from "@evoloop/ui";
import { ownSessionMadeAgain, type OwnSession, type OwnSessionEndRequest } from "@evoloop/contracts/own-sessions";
import type { Ending } from "../../../shared/bridge";
import { ask, useLink, useSpace } from "../../data/hooks";
import { noAnswer, NotDone } from "../../shell/NotDone";
import { Why } from "../../shell/Why";
import { committedToEnd } from "../scene/asked";
import { operationFor } from "./operation";

type How = OwnSessionEndRequest["how"];
/** What was read before ending, and which version of the session it was: ending is asked for that one, so that nothing unseen is ended. */
export type Seen = { stands: Ending; version: number };
/** Said of a directory whose changes are more than are named one by one (`ownSessionPartialDirectory` of the service's contract). */
const partly = "这个目录里还有别的改动，没一一列出";
const unreachable = "现在连不上服务，结束不了。";

/** The one request that ends a session one of the ways, of the session as it was read. */
export async function askToEnd(spaceId: string, session: OwnSession, how: How, seen: Seen | null) {
  const expectedTree = seen?.stands.tree ?? null, expectedVersion = how !== "keep" && seen ? seen.version : session.version;
  // Ending these two ways takes back the words that are waiting: the ones shown here, and the service refuses if there are others by now.
  const dropUnsent = how === "plain" || how === "discard" ? (seen?.stands.unsent ?? []).map(item => item.messageId) : [];
  const operationId = operationFor(`end:${session.id}:${expectedVersion}:${expectedTree}:${how}:${dropUnsent.join(",")}`);
  const reply = await ask("own.end", { spaceId, id: session.id, end: { operationId, expectedVersion, expectedTree, how, ...dropUnsent.length ? { dropUnsent } : {} } });
  // What the last commit was asked for is changed only by what the service took on; with no answer, a commit to end may well have been taken.
  if (how === "pull_request" && (reply.ok || reply.error.code === "UNREACHABLE")) committedToEnd.add(session.sessionId);
  else if (reply.ok) committedToEnd.delete(session.sessionId);
  return reply;
}
/** What was read may have moved meanwhile: it is read and shown again. */
export const movedSince = (code: string): boolean => ["CHANGES_MOVED", "VERSION_CONFLICT", "UNCOMMITTED_CHANGES", "WORDS_UNSENT"].includes(code);

/** `onSent`: one of the ways has been asked for, whatever comes of it. `onDone`: the service took it on, and this is the session as it answered. */
export function EndDialog({ session, working = false, onClose, onSent, onDone }: { session: OwnSession; working?: boolean; onClose: () => void; onSent?: (() => void) | undefined; onDone?: ((after: OwnSession) => void) | undefined }) {
  const { id: spaceId } = useSpace(), link = useLink(), offline = link.state === "offline" || link.state === "stopped";
  const [seen, setSeen] = useState<Seen | null>(null);
  // `doing` is the way that was pressed and is not answered yet; `unreadable`, why what stands could not be read.
  const [trouble, setTrouble] = useState<string | null>(null), [doing, setDoing] = useState<How | null>(null), [discarding, setDiscarding] = useState(false), [again, setAgain] = useState(0);
  const [unreadable, setUnreadable] = useState<string | null>(null), [toKeep, setToKeep] = useState(false), busy = doing !== null;
  useEffect(() => {
    let gone = false;
    // What was shown stays while it is read again, so that the dialog does not fold up and open again.
    void ask("own.ending", { spaceId, id: session.id }).then(reply => {
      if (gone) return;
      if (reply.ok) setSeen({ stands: reply.value, version: session.version });
      setUnreadable(reply.ok ? null : reply.error.message);
    });
    return () => { gone = true; };
  }, [spaceId, session.id, session.version, again]);
  // It is put aside before its terminals are closed and the answer comes, and also where no answer comes.
  const isKept = toKeep && session.state === "kept";
  useEffect(() => { if (isKept) onClose(); }, [isKept, onClose]);
  // Closed before the answer came, it does not close the one that is open by then.
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const end = async (how: How) => {
    // Kept, nothing is taken away: it is not asked for what was seen, and works also when that cannot be read.
    if (busy || !seen && how !== "keep") return;
    setDoing(how); setTrouble(null); setToKeep(how === "keep");
    onSent?.();
    const reply = await askToEnd(spaceId, session, how, seen);
    setDoing(null);
    if (reply.ok) { onDone?.(reply.value); return here.current ? onClose() : undefined; }
    if (reply.error.code === "UNREACHABLE") return setTrouble(noAnswer);
    setTrouble(reply.error.message);
    // Something moved meanwhile: show it as it is now.
    if (movedSince(reply.error.code)) setAgain(value => value + 1);
  };

  const stands = seen?.stands, changes = stands?.changes?.files ? stands.changes : null;
  // Without its working directory (`changes` is null) nothing can be committed or pushed there.
  const request = !!session.branch && session.state !== "failed" && !!stands?.changes && !!(changes || stands.unpushed);
  const off = !seen || busy;
  // Ending takes the service: said on the buttons themselves. It also stops what is at work, whichever way is pressed.
  const blocked = offline ? unreachable : null;
  const waiting = stands?.unsent?.length ?? 0, gone = stands?.ignored, goneCount = (gone?.names.length ?? 0) + (gone?.more ?? 0), partial = gone?.partial ?? [];
  // What was not read is said so: left out, it would be taken for there being none. Only one with code of its own has a copy of it.
  const pr = session.pullRequest, merged = pr?.state === "merged";
  // Merged with nothing left beside it, how the checks here stood no longer says whether anything would be lost.
  const allIn = merged && !!stands?.changes && !stands.changes.files && !stands.unpushed;
  const code = !!session.repository && session.state !== "failed", unread = (what: "checks" | "services" | "terminals") => !!stands?.unread?.includes(what);
  // What is saved before the changes are thrown away does not take in what git is told to ignore.
  const left = [waiting ? `排着的 ${waiting} 句话不会发出去。` : "", goneCount || partial.length ? "被忽略的文件不在存的那份里。" : ""].join("");
  if (discarding && changes) return <ConfirmDialog open danger title={`丢掉 ${changes.files} 个文件的改动？`} description={`丢掉前会存一份，留 7 天。${left}`} confirmLabel={working ? "打断并丢掉" : "丢掉并结束"}
    onConfirm={() => { setDiscarding(false); void end("discard"); }} onCancel={() => setDiscarding(false)} />;
  // On the one that was pressed, in place of what it says at its side.
  const under = (how: How) => doing === how && (working ? "正在停它" : "正在办");
  const reread = <Way icon={RotateCw} name="重试" first={!stands} disabled={busy} onClick={() => { setTrouble(null); setUnreadable(null); setAgain(value => value + 1); }} />;
  const keep = (side: string) => session.state === "open" && <Way icon={Clock} name={working ? "打断，先留着" : "先留着，下次接着改"} side={under("keep") || side} disabled={busy} blocked={blocked} onClick={() => void end("keep")} />;
  return (
    // Not closed while the service has it: what it answers, such as that nothing was done, is said here and nowhere else. With no connection none comes.
    <Dialog open onOpenChange={next => { if (!next && (!busy || offline)) onClose(); }}>
      {/* Taller than the smallest window when much is left standing. */}
      <DialogContent className="max-h-[calc(100vh-32px)] w-[min(520px,calc(100vw-32px))] overflow-y-auto [&>*]:flex-none">
        <DialogTitle>{changes ? "结束前，这些改动怎么办" : "结束这个会话"}</DialogTitle>
        <DialogDescription className="sr-only">结束前要处理的事</DialogDescription>
        {!stands && !unreadable && <p role="status" aria-label="正在看还有什么没处理" className="flex justify-center py-3"><LoaderCircle size={16} aria-hidden="true" className="animate-spin text-text-secondary" /></p>}
        {!stands && unreadable && <>
          <NotDone unknown={trouble === noAnswer}>{trouble}{unreadable}</NotDone>
          <div className="flex flex-col gap-2">
            {reread}
            {keep("开着的终端会关掉")}
          </div>
        </>}
        {stands && <>
          <ul aria-label="还在的" className="flex flex-col border-t border-border empty:hidden">
            {pr && <Stands icon={merged ? Check : GitPullRequest} mark={merged ? "text-[var(--role-green)]" : undefined} name={`PR #${pr.number}`}>
              <span className={merged ? "text-[var(--role-green)]" : ""}>{merged ? "合了" : pr.state === "open" ? "还没合" : "关了，没合"}</span></Stands>}
            {changes && <Stands icon={FileDiff} name={`${changes.files} 个文件，还没提交`}>{!!changes.added && <span className="text-[var(--role-green)]">+{changes.added}</span>} {!!changes.removed && <span className="text-destructive">−{changes.removed}</span>}</Stands>}
            {code && !stands.changes && <Unread icon={FileDiff} name="没提交的改动" />}
            {!!stands.unpushed && session.branch && <Stands icon={GitBranch} name={`${stands.unpushed} 个提交还没推`}>分支留着</Stands>}
            {!!stands.unbranched && <Stands icon={GitCommitHorizontal} name={`${stands.unbranched} 个提交不在任何分支上`}>会另存一份</Stands>}
            {code && stands.unbranched === undefined && <Unread icon={GitCommitHorizontal} name="不在任何分支上的提交" />}
            {!!waiting && <Stands icon={MessageSquare} name={`还排着 ${waiting} 句话没发出去`}>结束、丢掉就不发了</Stands>}
            {stands.unsent === undefined && <Unread icon={MessageSquare} name="排着没发出去的话" />}
            {allIn ? null : unread("checks") ? <Unread icon={Minus} name="检查" /> : stands.checks && <Stands name="检查"
              // The mark says it passed only when it did, and nothing has changed since.
              icon={stands.checks.passed === false ? X : stands.checks.passed === true && !stands.checks.staleSinceChange ? Check : Minus}>
              <span className={stands.checks.passed === true ? "text-[var(--role-green)]" : stands.checks.passed === false ? "text-destructive" : ""}>{stands.checks.passed === true ? "通过" : stands.checks.passed === false ? "没过" : "看不出结果"}</span>
              {stands.checks.staleSinceChange && "，之后又改过"}
            </Stands>}
            {unread("services") ? <Unread icon={Server} name="开发服务" /> : !!stands.services.length && <Stands icon={Server} name={stands.services.length > 1 ? `开发服务 ${stands.services.length}` : "开发服务"}>结束后停掉</Stands>}
            {unread("terminals") ? <Unread icon={SquareTerminal} name="终端" /> : !!stands.terminals.length && <Stands icon={SquareTerminal} name={`终端 ${stands.terminals.length}`}>{session.state === "open" ? "结束、先留着都会关掉" : "结束后关掉"}</Stands>}
            {code && !gone && <Unread icon={Trash2} name="会删掉的忽略文件" />}
            {!!stands.repositories?.length && <Listed title="里面另有的仓库，删之前整个存一份，留 7 天" label="另有的仓库" names={stands.repositories} more={stands.moreRepositories} />}
            {!!stands.submoduleCommits?.length && <Listed title="子模块里没推的提交，删之前存一份，留 7 天" label="有没推提交的子模块" names={stands.submoduleCommits} />}
            {!!(goneCount || partial.length) && <Ignored names={gone!.names} partial={partial} more={gone!.more} />}
          </ul>
          {(trouble || unreadable) && <NotDone unknown={trouble === noAnswer}>{trouble}{unreadable}</NotDone>}
          <div className="flex flex-col gap-2">
            {/* What is listed is from before: it could not be read since. */}
            {unreadable && reread}
            {request && <Way icon={GitBranch} name={`${working ? "打断，" : ""}${session.pullRequest?.state === "open" ? "提交并更新 PR" : "提交并创建 PR"}`} side={under("pull_request") || <span className="font-mono">{session.branch}</span>} first disabled={off} blocked={blocked} onClick={() => void end("pull_request")} />}
            {!changes && <Way icon={X} name={working ? "打断并结束" : "结束会话"} side={under("plain")} first={!request} disabled={off} blocked={blocked} onClick={() => void end("plain")} />}
            {keep("在左栏“先留着”里")}
            {changes && <Way icon={X} name={working ? "打断并丢掉这些改动" : "丢掉这些改动"} side={under("discard") || "会再问一次"} danger disabled={off} blocked={blocked} onClick={() => setDiscarding(true)} />}
          </div>
        </>}
      </DialogContent>
    </Dialog>
  );
}

function Stands({ icon: Icon, mark = "text-text-secondary", name, children }: { icon: LucideIcon; mark?: string | undefined; name: string; children: ReactNode }) {
  return (
    <li className="flex h-12 items-center gap-3 border-b border-border text-small">
      <Icon size={16} aria-hidden="true" className={`flex-none ${mark}`} />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="flex-none text-text-secondary">{children}</span>
    </li>
  );
}

/** What git was told to ignore and goes with the working directory. What is built or installed again is folded into one line, all its names still
 * to be had: the rest is what somebody might miss, and would drown among them. Those not listed are not known, so they are not among the folded. */
function Ignored({ names, partial, more }: { names: string[]; partial: string[]; more: number }) {
  const [open, setOpen] = useState(false);
  const made = (all: string[]) => all.filter(name => ownSessionMadeAgain(name)), rest = (all: string[]) => all.filter(name => !ownSessionMadeAgain(name));
  const count = made(names).length + made(partial).length, alone = !!count && !rest(names).length && !rest(partial).length && !more;
  const list = (label: string, shown: string[], part: string[], className: string) => <ul aria-label={label} className={`max-h-[96px] overflow-y-auto font-mono text-label text-text-secondary ${className}`}>
    {shown.map(name => <li key={name} className="truncate" title={name}>{name}</li>)}
    {part.map(name => <Why key={`partial:${name}`} words={`${name} ${partly}`}><li tabIndex={0} className="truncate">{name} <span className="font-sans">里面还有别的</span></li></Why>)}
  </ul>;
  const chevron = open ? <ChevronUp size={16} aria-hidden="true" className="flex-none text-text-secondary" /> : <ChevronDown size={16} aria-hidden="true" className="flex-none text-text-secondary" />;
  const trash = <Trash2 size={16} aria-hidden="true" className="flex-none text-text-secondary" />;
  if (alone) return (
    <li className="border-b border-border text-small">
      <button type="button" aria-expanded={open} onClick={() => setOpen(now => !now)} className="flex min-h-12 w-full items-center gap-3 py-2 text-left">
        {trash}<span className="min-w-0 flex-1">编译和安装出来的 {count} 项会删掉，一般能重新生成</span>{chevron}
      </button>
      {open && list("编译和安装出来的", made(names), made(partial), "pb-2.5 pl-7")}
    </li>
  );
  return (
    <li className="flex gap-3 border-b border-border py-2.5 text-small">
      <Trash2 size={16} aria-hidden="true" className="mt-0.5 flex-none text-text-secondary" />
      <div className="min-w-0 flex-1">
        <p>结束会删掉，不留底</p>
        {list("会删掉的文件", rest(names), rest(partial), "mt-1 empty:hidden")}
        {!!more && <p className="text-label text-text-secondary">另有 {more} 个没列出来</p>}
        {!!count && <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(now => !now)} className="mt-1 flex min-h-8 w-full items-center gap-3 text-left text-label text-text-secondary">
            <span className="min-w-0 flex-1">编译和安装出来的 {count} 项，一般能重新生成</span>{chevron}
          </button>
          {open && list("编译和安装出来的", made(names), made(partial), "")}
        </>}
      </div>
    </li>
  );
}

/** Directories with a git history of their own, one by one. */
function Listed({ title, label, names, more }: { title: string; label: string; names: string[]; more?: number | undefined }) {
  return (
    <li className="flex gap-3 border-b border-border py-2.5 text-small">
      <FolderGit2 size={16} aria-hidden="true" className="mt-0.5 flex-none text-text-secondary" />
      <div className="min-w-0 flex-1">
        <p>{title}</p>
        <ul aria-label={label} className="mt-1 max-h-[96px] overflow-y-auto font-mono text-label text-text-secondary">
          {names.map(name => <li key={name} className="truncate" title={name}>{name}</li>)}
        </ul>
        {!!more && <p className="text-label text-text-secondary">另有 {more} 个</p>}
      </div>
    </li>
  );
}

function Unread({ icon, name }: { icon: LucideIcon; name: string }) {
  return <Stands icon={icon} name={name}><span className="text-text-secondary">没读到</span></Stands>;
}

/** `blocked`: why it cannot be pressed now; the keyboard still reaches it, and the reason is read there. */
function Way({ icon: Icon, name, side, first = false, danger = false, disabled, blocked, onClick }: { icon: LucideIcon; name: string; side?: ReactNode; first?: boolean; danger?: boolean; disabled: boolean; blocked?: string | null; onClick: () => void }) {
  return (
    <Why words={blocked ?? null}>
      <button type="button" disabled={!blocked && disabled} aria-disabled={!!blocked || undefined} onClick={blocked ? undefined : onClick}
        className={`flex h-12 items-center gap-3 rounded-lg border px-4 text-left text-small hover:bg-selected disabled:cursor-default disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent ${first ? "border-foreground font-semibold" : "border-line-strong"} ${danger ? "text-destructive" : ""}`}>
        <Icon size={16} aria-hidden="true" className="flex-none" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {side && <span className="min-w-0 max-w-[55%] flex-none truncate text-label font-normal text-text-secondary">{side}</span>}
      </button>
    </Why>
  );
}
