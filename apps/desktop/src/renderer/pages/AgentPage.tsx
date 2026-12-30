/** One resident agent (canvas boards Agent, AgentWide, States): the conversation fills the page; its right half is opened from the head. */
import { useCallback, useState } from "react";
import { fitted, writePointed, type Pointed } from "../../shared/pointed";
import { waitingIn, type TeamMember } from "../../shared/team";
import { ask, useLink, useResource, useSpace } from "../data/hooks";
import { LineIcon } from "../shell/icons";
import { PageHead } from "../shell/PageHead";
import { Chat, Empty } from "./agent/Chat";
import { Header } from "./agent/Header";
import { OpenFile, OpenLinked } from "./agent/context";
import { OpenLocal } from "./agent/Markdown";
import { besideScene, Scene } from "./scene/Scene";
import { chatArea, overChat, tabbed, useSides } from "./scene/narrow";
import { useParted } from "./scene/parted";
import { useLinkedFiles } from "./scene/useLinkedFiles";
import { useLeft } from "./session/left";
import { useSmallBox } from "./session/smallbox";
import type { SceneProps } from "./session/slot";

/** `above`: what is asked and already stands elsewhere on this page: its card is not drawn a second time in the chat. `panel`: the page is the
 * agent's own, and has a right half; where the chat stands on another page it has none. */
export function AgentPage({ member, onOpenAgent, onOpenTask, taskHere, above, panel = false }: { member: TeamMember; onOpenAgent: (memberId: string) => void;
  onOpenTask?: (taskId: string) => void; taskHere?: string; above?: ReadonlySet<string>; panel?: boolean }) {
  const { id: spaceId } = useSpace(), link = useLink(), me = useResource("me").data;
  const [right, change, read] = useLeft(member.id, "agent");
  // What the right half looks at is the agent's main Session now: nothing to open without one.
  const session = panel && member.chat ? member.sessionId : null;
  const open = !!session && right.open;
  // Narrowed, the two sides are one row of tabs.
  const asked = waitingIn(useResource("decisions").data, member.sessionIds);
  const sides = useSides(!!session, member.chat ? member.state === "working" : null, asked, open && right.wide), { narrow, front } = sides;
  const { column, style, line } = useParted(!narrow && open && !right.wide);
  const point = useCallback((next: Pointed | null) => change({ pointed: next && fitted(next) }), [change]);
  const { boxed, wrote, away, small, leave } = useSmallBox(right.pointed);
  const [address, setAddress] = useState<{ port: number; path: string } | null>(null);
  // Narrowed, one put away comes back beside the conversation once widened, not filling the page.
  const shut = narrow && !open;
  const show = useCallback((next: { port: number; path: string }) => { setAddress(next); change({ open: true, tab: "preview", ...shut ? { wide: false } : {} }); }, [change, shut]);
  const [file, setFile] = useState<SceneProps["file"]>(null);
  const openFile = useCallback((path: string | null) => { setFile({ path }); change({ open: true, tab: "changes", ...shut ? { wide: false } : {} }); }, [change, shut]);
  const openLinked = useCallback((path: string) => { setFile({ path, whole: true }); change({ open: true, tab: "files", ...shut ? { wide: false } : {} }); }, [change, shut]);
  const linked = useLinkedFiles(session, openLinked, openFile);
  const offline = link.state === "offline" || link.state === "stopped";
  const blocked = offline ? "离线，发不出去" : me?.mayMessage === false ? "你没有发话的权限" : null;
  const say = async (words: string) => {
    const said = words.trim();
    if (blocked || !member.chat) return blocked ?? "现在还聊不了";
    if (!said) return "还没写要说什么";
    const content = right.pointed ? writePointed(right.pointed, said) : said;
    if (content.length > 16_000) return "太长了，删短一点，或少选一些";
    const reply = await ask("chat.send", { spaceId, target: member.chat, content, whenBusy: member.state === "blocked" ? "queue" : "interject" });
    if (!reply.ok) return reply.error.message;
    point(null);
    return null;
  };
  const button = session && !open && !narrow ? <button type="button" aria-label="打开右边" title="打开右边" onClick={() => change({ open: true })}
    className="flex size-8 items-center justify-center rounded-md text-text-secondary hover:bg-selected"><LineIcon name="pane" /></button> : null;
  return (
    <div className="appear @container relative flex min-h-0 flex-1">
      <div ref={column} style={style} className={`flex min-h-0 min-w-0 flex-col ${narrow ? "flex-1" : besideScene(open, right.wide)}`}>
        {member.chat ? <OpenLocal.Provider value={session ? show : null}><OpenLinked.Provider value={linked}><OpenFile.Provider value={session ? openFile : null}>
          <Chat who={member} target={member.chat} head={told => <Header name={member.name} {...told} actions={button} />} onOpenAgent={onOpenAgent} onOpenTask={onOpenTask}
            taskHere={taskHere} above={above} area={chatArea(sides)} covered={sides.aside} composer={{ ...member.runtime ? { engine: member.runtime.provider } : {}, ...session && read ? { attach: { pointed: right.pointed, point, small, leave } } : {} }} />
        </OpenFile.Provider></OpenLinked.Provider></OpenLocal.Provider>
          : <><PageHead title={member.name} /><Empty words={member.lead ? "它现在没有开着的会话" : "它现在没有开着的会话，等统筹给它开一个"} /></>}
      </div>
      {line}
      {(narrow || open) && <div className={`flex min-h-0 min-w-0 flex-col ${narrow ? overChat(sides.aside) : "flex-1 border-l border-border"}`}>
        {/* A seat that takes another main Session is looked at afresh: nothing of the one before is carried over. */}
        <Scene key={session} sessionId={session!} own={null} tab={right.tab} tabbed={tabbed(sides, () => change({ wide: false }))}
          onTab={tab => { if (narrow) front(true); change({ tab, ...narrow ? { open: true, ...right.open ? {} : { wide: false } } : {} }); }} wide={right.wide} onWide={wide => change({ wide })}
          close={() => change({ open: false })} pointed={right.pointed} point={point} away={away} boxed={boxed} wrote={wrote} say={say} sayBlocked={blocked} covered={false}
          address={address} went={() => setAddress(null)} file={file} sought={() => setFile(null)} />
      </div>}
    </div>
  );
}
