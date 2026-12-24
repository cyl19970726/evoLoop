/** Before one's own session is ended (canvas board DevEnd): what is still standing, and what becomes of the changes. */
import { useEffect, useState, type ReactNode } from "react";
import { Check, Clock, FileDiff, FolderGit2, GitBranch, GitCommitHorizontal, MessageSquare, Server, SquareTerminal, Trash2, X, type LucideIcon } from "lucide-react";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogTitle } from "@evoloop/ui";
import { ownSessionPartialDirectory, type OwnSession, type OwnSessionEndRequest } from "@evoloop/contracts/own-sessions";
import type { Ending } from "../../../shared/bridge";
import { ask, useLink, useSpace } from "../../data/hooks";
import { operationFor } from "./operation";

type How = OwnSessionEndRequest["how"];

export function EndDialog({ session, onClose }: { session: OwnSession; onClose: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink(), offline = link.state === "offline" || link.state === "stopped";
  // What was read, and which version of the session it was: ending is asked for that one, so that nothing unseen is ended.
  const [seen, setSeen] = useState<{ stands: Ending; version: number } | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null), [busy, setBusy] = useState(false), [discarding, setDiscarding] = useState(false), [again, setAgain] = useState(0);
  useEffect(() => {
    let gone = false;
    // What was shown stays while it is read again, so that the dialog does not fold up and open again.
    void ask("own.ending", { spaceId, id: session.id }).then(reply => {
      if (gone) return;
      if (reply.ok) setSeen({ stands: reply.value, version: session.version }); else setTrouble(reply.error.message);
    });
    return () => { gone = true; };
  }, [spaceId, session.id, session.version, again]);

  const end = async (how: How) => {
    if (!seen || busy) return;
    const expectedTree = seen.stands.tree;
    // Ending these two ways takes back the words that are waiting: the ones shown here, and the service refuses if there are others by now.
    const dropUnsent = how === "plain" || how === "discard" ? (seen.stands.unsent ?? []).map(item => item.messageId) : [];
    const operationId = operationFor(`end:${session.id}:${seen.version}:${expectedTree}:${how}:${dropUnsent.join(",")}`);
    setBusy(true); setTrouble(null);
    const reply = await ask("own.end", { spaceId, id: session.id, end: { operationId, expectedVersion: seen.version, expectedTree, how, ...dropUnsent.length ? { dropUnsent } : {} } });
    setBusy(false);
    if (reply.ok) return onClose();
    if (reply.error.code === "UNREACHABLE") return setTrouble("没收到回话，再按一次，不会做两遍。");
    setTrouble(reply.error.message);
    // Something moved meanwhile: show it as it is now.
    if (["CHANGES_MOVED", "VERSION_CONFLICT", "UNCOMMITTED_CHANGES", "WORDS_UNSENT"].includes(reply.error.code)) setAgain(value => value + 1);
  };

  const stands = seen?.stands, changes = stands?.changes?.files ? stands.changes : null;
  const request = !!session.branch && session.state !== "failed" && !!(changes || stands?.unpushed);
  const off = !seen || busy || offline;
  const waiting = stands?.unsent?.length ?? 0, gone = stands?.ignored, goneCount = (gone?.names.length ?? 0) + (gone?.partial?.length ?? 0) + (gone?.more ?? 0);
  // What is saved before the changes are thrown away does not take in what git is told to ignore.
  const left = [waiting ? `排着的 ${waiting} 句话不会发出去。` : "", goneCount ? `被忽略的 ${goneCount} 个文件不在存的那份里。` : ""].join("");
  if (discarding && changes) return <ConfirmDialog open danger title={`丢掉 ${changes.files} 个文件的改动？`} description={`丢掉前会存一份，留 7 天。${left}`} confirmLabel="丢掉并结束"
    onConfirm={() => { setDiscarding(false); void end("discard"); }} onCancel={() => setDiscarding(false)} />;
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      {/* Taller than the smallest window when much is left standing. */}
      <DialogContent className="max-h-[calc(100vh-32px)] w-[min(520px,calc(100vw-32px))] overflow-y-auto [&>*]:flex-none">
        <DialogTitle>{changes ? "结束前，这些改动怎么办" : "结束这个会话"}</DialogTitle>
        <DialogDescription className="sr-only">结束前要处理的事</DialogDescription>
        {/* Why it is open again after ending was asked: what changed, to be looked at before it is asked once more. */}
        {session.problem && session.state !== "failed" && <p role="status" className="text-label text-warning">{session.problem}</p>}
        {!stands ? <p role="status" className="text-text-secondary">{trouble ?? "正在看还有什么没处理"}</p> : <>
          <ul aria-label="还在的" className="flex flex-col border-t border-border empty:hidden">
            {changes && <Stands icon={FileDiff} name={`${changes.files} 个文件，还没提交`}><span className="text-[var(--role-green)]">+{changes.added}</span> <span className="text-destructive">−{changes.removed}</span></Stands>}
            {!!stands.unpushed && session.branch && <Stands icon={GitBranch} name={`${stands.unpushed} 个提交还没推`}>分支留着</Stands>}
            {!!stands.unbranched && <Stands icon={GitCommitHorizontal} name={`${stands.unbranched} 个提交不在任何分支上`}>会另存一份</Stands>}
            {!!waiting && <Stands icon={MessageSquare} name={`还排着 ${waiting} 句话没发出去`}>结束、丢掉就不发了</Stands>}
            {stands.checks && <Stands icon={Check} name="检查">
              <span className={stands.checks.passed === true ? "text-[var(--role-green)]" : stands.checks.passed === false ? "text-destructive" : ""}>{stands.checks.passed === true ? "通过" : stands.checks.passed === false ? "没过" : "看不出结果"}</span>
              {stands.checks.staleSinceChange && "，之后又改过"}
            </Stands>}
            {!!stands.services.length && <Stands icon={Server} name={stands.services.length > 1 ? `开发服务 ${stands.services.length}` : "开发服务"}>结束后停掉</Stands>}
            {!!stands.terminals.length && <Stands icon={SquareTerminal} name={`终端 ${stands.terminals.length}`}>结束后关掉</Stands>}
            {stands.unread?.map(part => <Stands key={part} icon={PARTS[part].icon} name={PARTS[part].name}>没读到</Stands>)}
            {!!stands.repositories?.length && <li className="flex gap-3 border-b border-border py-2.5 text-small">
              <FolderGit2 size={14} aria-hidden="true" className="mt-0.5 flex-none text-text-secondary" />
              <div className="min-w-0 flex-1">
                <p>里面另有的仓库，删之前整个存一份，留 7 天</p>
                <ul aria-label="另有的仓库" className="mt-1 max-h-[96px] overflow-y-auto font-mono text-label text-text-secondary">
                  {stands.repositories.map(name => <li key={name} className="truncate" title={name}>{name}</li>)}
                </ul>
              </div>
            </li>}
            {!!goneCount && <li className="flex gap-3 border-b border-border py-2.5 text-small">
              <Trash2 size={14} aria-hidden="true" className="mt-0.5 flex-none text-text-secondary" />
              <div className="min-w-0 flex-1">
                <p>结束会删掉，不留底</p>
                <ul aria-label="会删掉的文件" className="mt-1 max-h-[96px] overflow-y-auto font-mono text-label text-text-secondary">
                  {gone!.names.map(name => <li key={name} className="truncate" title={name}>{name}</li>)}
                  {gone!.partial?.map(name => <li key={`partial ${name}`} className="break-all">{name}（{ownSessionPartialDirectory}）</li>)}
                </ul>
                {!!gone!.more && <p className="text-label text-text-secondary">另有 {gone!.more} 个</p>}
              </div>
            </li>}
          </ul>
          {trouble && <p role="alert" className="text-label text-warning">{trouble}</p>}
          <div className="flex flex-col gap-2">
            {request && <Way icon={GitBranch} name="提交并创建 PR" side="建议" first disabled={off} onClick={() => void end("pull_request")} />}
            {!changes && <Way icon={X} name="结束会话" first={!request} disabled={off} onClick={() => void end("plain")} />}
            {session.state === "open" && <Way icon={Clock} name="先留着，下次接着改" side="在“接着做”里" disabled={off} onClick={() => void end("keep")} />}
            {changes && <Way icon={X} name="丢掉这些改动" side="会再问一次" danger disabled={off} onClick={() => setDiscarding(true)} />}
          </div>
        </>}
      </DialogContent>
    </Dialog>
  );
}

const PARTS = { checks: { icon: Check, name: "检查" }, services: { icon: Server, name: "开发服务" }, terminals: { icon: SquareTerminal, name: "终端" } };

function Stands({ icon: Icon, name, children }: { icon: LucideIcon; name: string; children: ReactNode }) {
  return (
    <li className="flex h-[41px] items-center gap-3 border-b border-border text-small">
      <Icon size={14} aria-hidden="true" className="flex-none text-text-secondary" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="flex-none text-text-secondary">{children}</span>
    </li>
  );
}

function Way({ icon: Icon, name, side, first = false, danger = false, disabled, onClick }: { icon: LucideIcon; name: string; side?: string; first?: boolean; danger?: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick}
      className={`flex h-[50px] items-center gap-3 rounded-lg border px-4 text-left text-small hover:bg-selected disabled:cursor-default disabled:opacity-50 ${first ? "border-foreground font-semibold" : "border-line-strong"} ${danger ? "text-destructive" : ""}`}>
      <Icon size={15} aria-hidden="true" className="flex-none" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {side && <span className="flex-none text-label font-normal text-text-secondary">{side}</span>}
    </button>
  );
}
