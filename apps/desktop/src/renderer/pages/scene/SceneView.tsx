/** The right half of a Session's page: the tabs, and what each shows. It speaks with the left half only through `SceneProps`, and with everything else through `SceneIO`. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "@evoloop/ui";
import type { ReactNode } from "react";
import { ArrowUpRight, ArrowDownLeft, CircleCheck, CircleDashed, CircleDot, CircleX, File, FileDiff, GitBranch, Globe, SquareTerminal, X } from "lucide-react";
import type { SceneRange } from "@evoloop/contracts/scene";
import { useAskedForPr } from "./asked";
import { Changes } from "./Changes";
import type { SceneProps, SceneTab } from "../session/slot";
import { shownRange, tabsOf } from "./entry";
import { Files, type Folds } from "./Files";
import { Pr } from "./Pr";
import { Tabstrip } from "./Tabstrip";
import { workShown } from "../../../shared/work";
import { PreviewTab } from "./Preview";
import { TerminalTab } from "./Terminal";
import { useIO } from "./io";
import { useReview } from "./reviewed";
import type { Tabbed } from "./narrow";
import { Moved, useSteadyRead } from "./steady";

const names = { preview: ["预览", Globe], changes: ["改动", FileDiff], terminal: ["终端", SquareTerminal], files: ["文件", File], pr: ["PR", GitBranch] } as const;

/** The mark before 任务, which goes with how far it has got. */
function mark(view: ReturnType<typeof workShown>): [typeof CircleDot, string] {
  if (!view) return [CircleDashed, ""];
  if (view.marks.includes("red")) return [CircleX, "text-destructive"];
  if (view.tone === "yours") return [CircleDot, "text-warning"];
  if (view.tone === "done") return [CircleCheck, "text-(--role-green)"];
  return view.tone === "idle" || view.tone === "stopped" ? [CircleDashed, ""] : [CircleDot, "text-running"];
}

/** What the 任务 tab is opened with. Its body reads the application's data, which this half does not: whoever puts the half there gives it. */
export interface WorkAt { port: number | null; openPreview: (port: number) => void; toChanges: () => void; open: (url: string) => void }
type Props = SceneProps & { workPanel?: ((at: WorkAt) => ReactNode) | undefined; tabbed?: Tabbed | undefined };

function Side(props: Props) {
  const tabs = tabsOf(props.own), chosen = props.tab === null ? "changes" : tabs.includes(props.tab) ? props.tab : tabs[0]!;
  const [file, setFile] = useState<string | null>(null);
  const [folds, setFolds] = useState<Folds>({ open: new Set(), to: null });
  // A file to be brought to the top of the changes; a new one each time it is asked for, so asking again goes there again.
  const [focus, setFocus] = useState<{ path: string } | null>(null);
  const [watch, setWatch] = useState<object | null>(null);
  const [port, setPort] = useState<number | null>(null);
  const [picked, setPicked] = useState<SceneRange | null>(null);
  // Come from 看改动, all of the branch is looked at, for this once: what the person picked themselves is left as it was.
  const [fromWork, setFromWork] = useState(false);
  // Here over whichever tab is up, so that a press for a pull request is seen to be over also while 改动 is not looked at.
  useAskedForPr(props.sessionId, props.own);
  useEffect(() => { if (chosen !== "changes") setFromWork(false); }, [chosen]);
  const wanted: SceneRange | null = fromWork && chosen === "changes" ? "branch" : picked;
  const to = (next: SceneTab) => { setFocus(null); setWatch(null); props.onTab(next); };
  const toBranch = () => { to("changes"); setFromWork(true); };
  // With somebody to try it the pull request is a Task, and its tab is called so.
  const work = props.workPanel && props.own?.pullRequest ? props.own.work ?? null : null;
  const [WorkIcon, workClass] = mark(work ? workShown(work, null, 0, props.own!.activity) : null);
  const running = useSteadyRead("scene.processes", work && chosen === "pr" ? {} : null).data?.services[0]?.port ?? null;
  // An address pressed in the chat: the preview is turned to, and goes there. One that is not among the services is asked for all the same, and
  // the service says whether it may be seen.
  const io = useIO(), { preview } = io;
  useEffect(() => {
    const address = props.address;
    if (!address) return;
    setPort(address.port);
    to("preview");
    preview?.go(address);
    props.went?.();
  }, [props.address]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const asked = props.file;
    if (!asked) return;
    if (asked.whole) { to("files"); setFile(asked.path); }
    else { to("changes"); if (asked.path !== null) setFocus({ path: asked.path }); }
    props.sought?.();
  }, [props.file]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!props.watch) return;
    to("changes");
    setWatch(props.watch);
    props.watched?.();
  }, [props.watch]); // eslint-disable-line react-hooks/exhaustive-deps
  // Not made yet, never made, or over: there is nothing to read, and what is not drawn reads nothing (the preview puts its page away). The pull
  // request an ended one made is still its own.
  const none = props.own?.state === "preparing" ? "正在准备" : props.own?.state === "failed" ? "会话没建成。"
    : props.own?.state === "ended" && !(chosen === "pr" && props.own.pullRequest) ? "这个会话已经结束。" : null;
  // One span for the number on the tab and the lists under it, read once here and handed down.
  const reading = !none && (tabs.includes("changes") || chosen === "files");
  const uncommitted = useSteadyRead("scene.changes", reading && (props.tab === null || chosen === "files" || (wanted ?? "uncommitted") === "uncommitted") ? { range: "uncommitted" } : null);
  // The service only reports uncommitted changes as unavailable when the directory has no Git working tree.
  const tab = props.tab === null && uncommitted.data?.unavailable ? "files" : chosen;
  const waiting = uncommitted.data && !uncommitted.data.unavailable ? uncommitted.data.files.length : props.own?.changes?.files;
  // A session of one's own without a branch, one that only looks or talks, has none to fall back on.
  const bare = !!props.own && !props.own.branch;
  const range = bare ? wanted ?? "uncommitted" : shownRange(wanted, waiting);
  const other = useSteadyRead("scene.changes", reading && range !== "uncommitted" ? { range } : null);
  const listed = range === "uncommitted" ? uncommitted : other;
  // Also over the other tabs, so that who was picked is still picked on coming back.
  const review = useReview(props.own, reading, listed.data?.tree ?? null);
  // The span picked holds for the changes, over other tabs too. The files are as they are now whatever it is: a turn's list is of how they were
  // when it ended.
  const present = bare ? "uncommitted" : shownRange(null, waiting);
  const third = useSteadyRead("scene.changes", reading && tab === "files" && present !== "uncommitted" && present !== range ? { range: present } : null);
  const current = present === "uncommitted" ? uncommitted : present === range ? other : third;
  // Until the list is read, or when it is cut short, the service's own count of what is not committed.
  const known = range === "uncommitted" ? props.own?.changes?.files : undefined;
  const changed = listed.data && !listed.data.unavailable ? listed.data.truncated ? known ?? listed.data.files.length : listed.data.files.length : known;
  // Narrowed, the conversation is one of the tabs: the row is text alone, the right side is not put away or widened, and with the conversation up
  // what a tab has put up stays, unseen (the preview puts its page away): what was picked or half written, and its terminal, are there on coming back.
  const { tabbed } = props, chatting = !!tabbed?.chat;
  const [put, setPut] = useState(!chatting);
  if (!chatting && !put) setPut(true);
  // A terminal takes the cursor as it comes up, but not where it is the window widening that brought it up: words are being written elsewhere then.
  // Until something is pressed here.
  const [view, setView] = useState({ chatting, widened: false });
  if (view.chatting !== chatting) setView({ chatting, widened: !chatting && !tabbed });
  // Counted each time 终端 is pressed: a shell that is already up takes the cursor then.
  const [called, setCalled] = useState(0);
  // Unseen, it takes no keys, and nothing stands on it: the chat's box shows what is picked.
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const at = document.activeElement; if (chatting && at instanceof HTMLElement && panel.current?.contains(at)) at.blur(); }, [chatting]);
  const noBox = useCallback(() => {}, []);
  const shown = chatting ? { ...props, boxed: noBox } : props;
  const tabClass = (on: boolean) => `flex flex-none items-center gap-1.5 border-b-2 ${tabbed ? `px-[11px] text-small ${on ? "border-foreground font-semibold" : "border-transparent text-text-secondary hover:text-foreground"}`
    : `px-3 @max-[480px]/half:px-2 text-small ${on ? "border-foreground" : "border-transparent text-text-secondary hover:text-foreground"}`}`;
  const dot = <><span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${tabbed ? "bg-foreground" : "bg-running"}`} /><span className="sr-only">有新的</span></>;
  return (
    <section aria-label="现场" data-session={props.sessionId} className="@container/half flex h-full min-h-0 min-w-0 flex-col"
      // A click, which a key on a button makes too.
      onClickCapture={() => { if (view.widened) setView({ ...view, widened: false }); }}>
      <div className={`flex flex-none items-stretch border-b border-border ${tabbed ? "pointer-events-auto h-12 bg-background px-1.5" : "window-drag h-12 pl-2 pr-2.5"}`}>
        <Tabstrip label="现场页签" chosen={chatting ? "chat" : tab}>
          {tabbed && <button type="button" role="tab" aria-selected={chatting} onClick={tabbed.toChat} className={tabClass(chatting)}>对话{tabbed.unseen && dot}</button>}
          {tabs.map(key => {
            const [name, Icon] = key === "pr" && work ? ["任务", WorkIcon] as const : names[key], on = !chatting && key === tab;
            return (
              <button key={key} type="button" role="tab" aria-selected={on} onClick={() => { if (key === "terminal") setCalled(count => count + 1); to(key); }} className={tabClass(on)}>
                {!tabbed && <Icon size={16} aria-hidden="true" className={`@max-[480px]/half:hidden ${key === "pr" && work ? workClass : ""}`} />}{name}{key === "changes" && !!changed && <span className="text-caption font-normal tabular-nums text-muted-foreground">{changed}</span>}
                {key === "preview" && props.news && dot}
              </button>
            );
          })}
        </Tabstrip>
        {!tabbed && <div className="window-still ml-auto flex items-center">
          <IconButton compact label={props.wide ? "缩回右半边" : "放大右半边"} icon={props.wide ? <ArrowDownLeft aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />} onClick={() => props.onWide(!props.wide)} />
          <IconButton compact label="收起右半边" icon={<X aria-hidden="true" />} onClick={props.close} />
        </div>}
      </div>
      {put && <div ref={panel} role="tabpanel" aria-label={tab === "pr" && work ? "任务" : names[tab][0]} className={`flex min-h-0 flex-1 flex-col${chatting ? " invisible" : ""}`}>
        {none ? <p className="px-4 py-3 text-small">{none}</p> : <>
          {tab === "preview" && <PreviewTab props={shown} port={port} setPort={setPort} unseen={chatting} />}
          {tab === "changes" && <Changes props={shown} range={range} picked={wanted} bare={bare} choose={next => { setFromWork(false); setPicked(next); }} read={listed} focus={focus} review={review} watch={watch} />}
          {tab === "terminal" && <TerminalTab called={called} leaveCursor={view.widened} props={shown} port={next => { props.chose?.(); setPort(next); to("preview"); }} />}
          {tab === "files" && <Files props={shown} read={current} chosen={file} choose={setFile} folds={folds} fold={setFolds}
            showChanges={path => { setFocus({ path }); if (!listed.data?.files.some(item => item.path === path)) setPicked(null); props.onTab("changes"); }} />}
          {tab === "pr" && props.own && (work ? props.workPanel!({ port: running, openPreview: next => { props.chose?.(); setPort(next); to("preview"); }, toChanges: toBranch, open: url => io.openExternal(url) })
            : <Pr sessionId={props.sessionId} own={props.own} reviewed={(review ? review.brief : props.own.review) ?? undefined} toChanges={toBranch} end={props.end} />)}
        </>}
      </div>}
    </section>
  );
}

/** Under whatever reads and writes it is given. Nothing of one Session stays on screen for the next. */
export function SceneView(props: Props) {
  const moved = props.own ? `${props.own.state} ${props.own.activity} ${!!props.own.helpersAtWork} ${props.own.changes?.files}` : "";
  return <Moved.Provider value={moved}><Side key={props.sessionId} {...props} /></Moved.Provider>;
}
