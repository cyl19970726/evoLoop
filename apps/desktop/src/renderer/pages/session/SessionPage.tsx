/** One session of one's own (canvas boards DevTerm, DevEnd): the conversation on the left, what it works on to the right. */
import { useState } from "react";
import { useLink, useResource } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { LineIcon } from "../../shell/icons";
import { Scene } from "../scene/Scene";
import type { Pointed } from "../../../shared/pointed";
import type { SceneTab } from "./slot";

/** How the right half of each session was left, while the window lives. */
const left = new Map<string, { open: boolean; wide: boolean; tab: SceneTab; pointed: Pointed | null }>();

export function SessionPage({ id, back }: { id: string; back: { name: string; go: () => void } }) {
  const list = useResource("ownSessions"), link = useLink();
  const session = list.data?.find(item => item.id === id);
  const [right, setRight] = useState(() => left.get(id) ?? { open: true, wide: false, tab: "changes" as SceneTab, pointed: null });
  const change = (more: Partial<typeof right>) => setRight(before => { const next = { ...before, ...more }; left.set(id, next); return next; });
  const offline = link.state === "offline" || link.state === "stopped";
  if (!session) return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="会话" back={back} />
      <p role="status" className="flex flex-1 items-center justify-center px-7 text-heading text-text-secondary">{list.data || list.error ? "这个会话读不到" : "正在读会话"}</p>
    </div>
  );
  // Nothing is said from here yet: the conversation comes to the left half first.
  const unsaid = offline ? "离线，发不出去" : "这一版还不能从这里发话";
  return (
    <div className="appear flex min-h-0 flex-1">
      <div className={`flex min-h-0 min-w-0 flex-col ${right.open && right.wide ? "w-[320px] flex-none" : "flex-1"}`}>
        <PageHead title={session.title} back={back} long actions={right.open ? undefined
          : <button type="button" aria-label="打开右边" title="打开右边" onClick={() => change({ open: true })} className="flex size-8 items-center justify-center rounded-md text-text-secondary hover:bg-selected"><LineIcon name="pane" /></button>} />
      </div>
      {right.open && <div className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-border">
        <Scene sessionId={session.sessionId} own={session} tab={right.tab} onTab={tab => change({ tab })} wide={right.wide} onWide={wide => change({ wide })}
          close={() => change({ open: false })} pointed={right.pointed} point={pointed => change({ pointed })} say={async () => unsaid} sayBlocked={unsaid} covered={false} />
      </div>}
    </div>
  );
}
