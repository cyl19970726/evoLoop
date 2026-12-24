/** Before one's own session is ended (canvas board DevEnd): what is still standing, and what becomes of the changes. */
import { useEffect, useState, type ReactNode } from "react";
import { Check, Clock, FileDiff, GitBranch, Server, SquareTerminal, X, type LucideIcon } from "lucide-react";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogTitle } from "@evoloop/ui";
import type { OwnSession, OwnSessionEnding, OwnSessionEndRequest } from "@evoloop/contracts/own-sessions";
import { ask, useLink, useSpace } from "../../data/hooks";
import { operationFor } from "./operation";

type How = OwnSessionEndRequest["how"];

export function EndDialog({ session, onClose }: { session: OwnSession; onClose: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink(), offline = link.state === "offline" || link.state === "stopped";
  // What was read, and which version of the session it was: ending is asked for that one, so that nothing unseen is ended.
  const [seen, setSeen] = useState<{ stands: OwnSessionEnding; version: number } | null>(null);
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
    const expectedTree = seen.stands.tree, operationId = operationFor(`end:${session.id}:${seen.version}:${expectedTree}:${how}`);
    setBusy(true); setTrouble(null);
    const reply = await ask("own.end", { spaceId, id: session.id, end: { operationId, expectedVersion: seen.version, expectedTree, how } });
    setBusy(false);
    if (reply.ok) return onClose();
    if (reply.error.code === "UNREACHABLE") return setTrouble("没收到回话，再按一次，不会做两遍。");
    setTrouble(reply.error.message);
    // Something moved meanwhile: show it as it is now.
    if (reply.error.code === "CHANGES_MOVED" || reply.error.code === "VERSION_CONFLICT" || reply.error.code === "UNCOMMITTED_CHANGES") setAgain(value => value + 1);
  };

  const stands = seen?.stands, changes = stands?.changes?.files ? stands.changes : null;
  const request = !!session.branch && session.state !== "failed" && !!(changes || stands?.unpushed);
  const off = !seen || busy || offline;
  if (discarding && changes) return <ConfirmDialog open danger title={`丢掉 ${changes.files} 个文件的改动？`} description="丢掉前会存一份，留 7 天。" confirmLabel="丢掉并结束"
    onConfirm={() => { setDiscarding(false); void end("discard"); }} onCancel={() => setDiscarding(false)} />;
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent className="w-[min(520px,calc(100vw-32px))]">
        <DialogTitle>{changes ? "结束前，这些改动怎么办" : "结束这个会话"}</DialogTitle>
        <DialogDescription className="sr-only">结束前要处理的事</DialogDescription>
        {!stands ? <p role="status" className="text-text-secondary">{trouble ?? "正在看还有什么没处理"}</p> : <>
          <ul aria-label="还在的" className="flex flex-col border-t border-border empty:hidden">
            {changes && <Stands icon={FileDiff} name={`${changes.files} 个文件，还没提交`}><span className="text-[var(--role-green)]">+{changes.added}</span> <span className="text-destructive">−{changes.removed}</span></Stands>}
            {!!stands.unpushed && <Stands icon={GitBranch} name={`${stands.unpushed} 个提交还没推`}>分支留着</Stands>}
            {stands.checks && <Stands icon={Check} name="检查">
              <span className={stands.checks.passed === true ? "text-[var(--role-green)]" : stands.checks.passed === false ? "text-destructive" : ""}>{stands.checks.passed === true ? "通过" : stands.checks.passed === false ? "没过" : "看不出结果"}</span>
              {stands.checks.staleSinceChange && "，之后又改过"}
            </Stands>}
            {!!stands.services.length && <Stands icon={Server} name={stands.services.length > 1 ? `开发服务 ${stands.services.length}` : "开发服务"}>结束后停掉</Stands>}
            {!!stands.terminals.length && <Stands icon={SquareTerminal} name={`终端 ${stands.terminals.length}`}>结束后关掉</Stands>}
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
