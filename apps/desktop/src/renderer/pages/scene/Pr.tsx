/** PR: the one this Session has, or the way to ask for one. No drawing of its own: number, state, link. */
import { useState } from "react";
import { Button } from "@evoloop/ui";
import { ExternalLink } from "lucide-react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { prButton, pressedPr, useAskedForPr } from "./asked";
import { refused, useIO } from "./io";
import { useSteadyRead } from "./steady";

const states = { open: ["开着", "text-done"], merged: ["已合并", "text-running"], closed: ["已关闭", "text-destructive"] } as const;

export function Pr({ sessionId, own }: { sessionId: string; own: OwnSession }) {
  const io = useIO();
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  const [sent, asked] = useAskedForPr(sessionId, own.activity === "working");
  const read = useSteadyRead("scene.changes", { range: "branch" }), branch = read.data;
  // Not read is said as such: it is not "no files".
  const files = branch && !branch.unavailable ? ` · ${branch.files.length} 个文件` : branch || read.error ? " · 改动没读到" : "";
  const pr = own.pullRequest, button = prButton(own, sent, pressedPr(sessionId));
  const check = useSteadyRead("scene.processes", {}).data?.check ?? null;
  const ask = async () => {
    setBusy(true); setTrouble(null);
    const result = await io.pullRequest();
    setBusy(false);
    if (refused(result)) setTrouble(result.message); else asked(own.version);
  };
  return (
    <section aria-label="PR" className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      {pr ? (
        <div className="rounded-[10px] border border-border p-4">
          <p className="flex items-center gap-3"><span className="text-body font-semibold">PR #{pr.number}</span><span className={`text-small ${states[pr.state][1]}`}>{states[pr.state][0]}</span></p>
          <p className="pt-1 font-mono text-label text-text-secondary">{own.branch}</p>
          <div className="pt-3"><Button variant="secondary" size="compact" onClick={() => io.openExternal(pr.url)}><ExternalLink aria-hidden="true" />打开</Button></div>
        </div>
      ) : (
        <div>
          <p className="text-small">这条分支还没有 PR。</p>
          <p className="pt-1 font-mono text-label text-text-secondary">{own.branch}{files}{check?.passed === false ? " · 检查没过" : ""}</p>
          <div className="pt-3"><Button variant="primary" size="compact" disabled={busy || button.off} onClick={() => void ask()}>{button.words}</Button></div>
          {trouble && <p role="alert" className="pt-2 text-small text-warning">{trouble}</p>}
        </div>
      )}
    </section>
  );
}
