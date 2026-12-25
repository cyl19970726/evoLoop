/** The right half of a Session's page: the tabs, and what each shows. It speaks with the left half only through `SceneProps`, and with everything else through `SceneIO`. */
import { useEffect, useState } from "react";
import { IconButton } from "@evoloop/ui";
import { ArrowUpRight, ArrowDownLeft, File, FileDiff, GitBranch, Globe, SquareTerminal, X } from "lucide-react";
import type { SceneRange } from "@evoloop/contracts/scene";
import { Changes } from "./Changes";
import type { SceneProps, SceneTab } from "../session/slot";
import { shownRange, tabsOf } from "./entry";
import { Files } from "./Files";
import { Pr } from "./Pr";
import { PreviewTab } from "./Preview";
import { TerminalTab } from "./Terminal";
import { useIO } from "./io";
import { Moved, useSteadyRead } from "./steady";

const names = { preview: ["预览", Globe], changes: ["改动", FileDiff], terminal: ["终端", SquareTerminal], files: ["文件", File], pr: ["PR", GitBranch] } as const;

function Side(props: SceneProps) {
  const tabs = tabsOf(props.own), tab = tabs.includes(props.tab) ? props.tab : tabs[0]!;
  const [file, setFile] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [port, setPort] = useState<number | null>(null);
  const [picked, setPicked] = useState<SceneRange | null>(null);
  // A span picked holds while the changes are looked at. Elsewhere, on the files above all, it is the files as they are now: a turn's list is of
  // how they were when it ended.
  const to = (next: SceneTab) => { setFocus(null); if (next !== tab) setPicked(null); props.onTab(next); };
  // An address pressed in the chat: the preview is turned to, and goes there. One that is not among the services is asked for all the same, and
  // the service says whether it may be seen.
  const { preview } = useIO();
  useEffect(() => {
    const address = props.address;
    if (!address) return;
    setPort(address.port);
    to("preview");
    preview?.go(address);
    props.went?.();
  }, [props.address]); // eslint-disable-line react-hooks/exhaustive-deps
  // Not made yet, never made, or over: there is nothing to read, and what is not drawn reads nothing (the preview puts its page away). The pull
  // request an ended one made is still its own.
  const none = props.own?.state === "preparing" ? "正在准备" : props.own?.state === "failed" ? "会话没建成。"
    : props.own?.state === "ended" && !(tab === "pr" && props.own.pullRequest) ? "这个会话已经结束。" : null;
  // One span for the number on the tab and the lists under it, read once here and handed down.
  const reading = !none && (tabs.includes("changes") || tab === "files");
  const uncommitted = useSteadyRead("scene.changes", reading && (picked ?? "uncommitted") === "uncommitted" ? { range: "uncommitted" } : null);
  const waiting = uncommitted.data && !uncommitted.data.unavailable ? uncommitted.data.files.length : props.own?.changes?.files;
  // A session of one's own without a branch, one that only looks or talks, has none to fall back on.
  const range = props.own && !props.own.branch ? picked ?? "uncommitted" : shownRange(picked, waiting);
  const other = useSteadyRead("scene.changes", reading && range !== "uncommitted" ? { range } : null);
  const listed = range === "uncommitted" ? uncommitted : other;
  // Until the list is read, or when it is cut short, the service's own count of what is not committed.
  const known = range === "uncommitted" ? props.own?.changes?.files : undefined;
  const changed = listed.data && !listed.data.unavailable ? listed.data.truncated ? known ?? listed.data.files.length : listed.data.files.length : known;
  return (
    <section aria-label="现场" data-session={props.sessionId} className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="window-drag flex h-12 flex-none items-stretch border-b border-border pl-2 pr-2.5">
        <div role="tablist" aria-label="现场页签" className="window-still flex min-w-0 overflow-x-auto">
          {tabs.map(key => {
            const [name, Icon] = names[key];
            return (
              <button key={key} type="button" role="tab" aria-selected={key === tab} onClick={() => to(key)}
                className={`flex flex-none items-center gap-1.5 border-b-2 px-3 text-small ${key === tab ? "border-foreground" : "border-transparent text-text-secondary hover:text-foreground"}`}>
                <Icon size={14} aria-hidden="true" />{name}{key === "changes" && !!changed && <span className="tabular-nums">{changed}</span>}
              </button>
            );
          })}
        </div>
        <div className="window-still ml-auto flex items-center">
          <IconButton compact label={props.wide ? "缩回右半边" : "放大右半边"} icon={props.wide ? <ArrowDownLeft aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />} onClick={() => props.onWide(!props.wide)} />
          <IconButton compact label="收起右半边" icon={<X aria-hidden="true" />} onClick={props.close} />
        </div>
      </div>
      <div role="tabpanel" aria-label={names[tab][0]} className="flex min-h-0 flex-1 flex-col">
        {none ? <p className="px-4 py-3 text-small text-text-secondary">{none}</p> : <>
          {tab === "preview" && <PreviewTab props={props} port={port} setPort={setPort} />}
          {tab === "changes" && <Changes props={props} range={range} choose={setPicked} read={listed} focus={focus} />}
          {tab === "terminal" && <TerminalTab props={props} port={next => { setPort(next); to("preview"); }} />}
          {tab === "files" && <Files props={props} read={listed} chosen={file} choose={setFile} showChanges={path => { setFocus(path); props.onTab("changes"); }} />}
          {tab === "pr" && props.own && <Pr sessionId={props.sessionId} own={props.own} />}
        </>}
      </div>
    </section>
  );
}

/** Under whatever reads and writes it is given. Nothing of one Session stays on screen for the next. */
export function SceneView(props: SceneProps) {
  const moved = props.own ? `${props.own.state} ${props.own.activity} ${props.own.changes?.files}` : "";
  return <Moved.Provider value={moved}><Side key={props.sessionId} {...props} /></Moved.Provider>;
}
