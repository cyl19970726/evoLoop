// 它能用的资料 (tools/design-canvas AgentE): the last card of 动态 and the first of 资料库. Rows with a tile each: the description of each duty the agent
// holds (to the duty's page, with its version), what that duty's runtime loads now, and the files this conversation read. The runtime is asked on every
// read, so the card reads it only once it has come into view (the column is on screen and the reader has scrolled to it); loading and failure are said in
// words, per duty.
import { useEffect, useRef, useState } from "react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { CollapsibleRow, Icon, IconTile, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { roleClient } from "../../shared/roleClient";
import { date } from "../../shared/ui/shared";
import type { DutyRead } from "./AgentPanel";
import { panelCard, panelCardHeading } from "./panelCard";
import { dutyVersionText, runtimeMaterials, type MaterialRow } from "./usableMaterialsPresentation";

const shownRows = 6;
const rowClass = "flex min-h-11 min-w-0 items-center gap-2.5";
const quiet = "flex min-h-11 items-center gap-2.5 rounded-md border border-dashed border-line-strong px-2.5 text-small text-muted-foreground";

function Row({ row }: { row: MaterialRow }) {
  return <li className={rowClass} data-material={row.kind}>
    <IconTile icon={<Icon name={row.kind === "skill" ? "star" : "plug"} size={16} />} tone={row.kind === "skill" ? "violet" : "teal"} size={32} />
    <span className="min-w-0 flex-1 truncate text-small text-foreground" title={row.detail ?? row.name}>{row.name}</span>
    <span className="shrink-0 text-caption text-muted-foreground">{row.end}</span>
  </li>;
}

/**
 * True once the page's first reads have come back, read or failed (later refreshes of what is already shown do not count): until then the cards above
 * this one are still short, and a block that is on screen only because of that is not one the reader came to. No time limit stands in for a read that
 * does not come back; the reader scrolling the column to this block settles it too. The cache is looked at two frames after each change, so reads the
 * page starts in the same commit, or once another read has come back, are counted. Settles once and stays.
 */
const firstLoad = { predicate: (query: Query) => query.state.status === "pending" && query.state.fetchStatus === "fetching" };
function useSettled(node: React.RefObject<Element | null>): boolean {
  const client = useQueryClient();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (settled) return;
    let frame = 0;
    const check = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      if (client.isFetching(firstLoad) === 0) setSettled(true); }); }); };
    const scrolled = (event: Event) => { if (event.target instanceof Element && node.current && event.target.contains(node.current)) setSettled(true); };
    const unsubscribe = client.getQueryCache().subscribe(check);
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    check();
    return () => { unsubscribe(); cancelAnimationFrame(frame); document.removeEventListener("scroll", scrolled, { capture: true }); };
  }, [client, node, settled]);
  return settled;
}

/**
 * True once the element has been on screen (and stays true): what is read only when the reader comes to it. It is read at once then, so the rows arrive
 * while the reader is at this block, not after the focus has moved on below it (where their arrival would push the focused element away).
 */
function useSeen<T extends Element>(ref: React.RefObject<T | null>, active: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!active || seen || !node) return;
    if (typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const observer = new IntersectionObserver(found => { if (found.some(item => item.isIntersecting)) setSeen(true); });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, ref, seen]);
  return seen;
}

type Duty = ObservedSession["roles"][number];

/** One duty: its description, then what its runtime loads. */
function DutyMaterials({ projectId, session, role, duty, rolesHref, enabled }: {
  projectId: string; session: ObservedSession; role: Duty; duty: DutyRead; rolesHref: string | null; enabled: boolean;
}) {
  // The same read the composer's "/" menu makes, under the same key: one answer for both.
  const roleId = session.kind === "owned" ? role.id : undefined;
  const runtime = useProjectQuery(projectId, ["roles", roleId, "runtime"], async () => {
    const view = await roleClient("", projectId).runtime(roleId!);
    if (view.projectId !== projectId || view.roleId !== roleId) throw new Error("运行时响应与当前职责不符");
    return view;
  }, { enabled: enabled && !!roleId, retry: false });
  const rows = runtime.data ? runtimeMaterials(runtime.data) : [];
  return <div className="flex min-w-0 flex-col gap-1" data-duty-materials={role.id}>
    <div className={rowClass} data-material="duty">
      <IconTile icon={<Icon name="document" size={16} />} tone="blue" size={32} />
      {rolesHref ? <a className="min-w-0 flex-1 truncate rounded-sm text-small text-foreground outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" href={rolesHref} title={role.responsibility || role.title}>职责说明 · {role.title}</a>
        : <span className="min-w-0 flex-1 truncate text-small text-foreground">职责说明 · {role.title}</span>}
      <span className="shrink-0 text-caption text-muted-foreground">{dutyVersionText(duty)}</span>
    </div>
    {session.kind !== "owned" ? <p className="text-caption text-muted-foreground">外部接入的智能体，加载什么技能不由这里的运行时决定，这里读不到。</p>
      : !enabled && !runtime.data ? <p className="text-caption text-muted-foreground">它加载的技能在这里出现时向运行时读取。</p>
      : runtime.isPending ? <p role="status" className="text-caption text-muted-foreground">正在向运行时读取它加载的技能…</p>
        : runtime.isError && !runtime.data ? <p role="alert" className="text-caption text-destructive" data-materials-failed="">技能没有读到：{errorText(runtime.error)}</p>
          : <>
            {runtime.isError && <p className="text-caption text-warning">重新读取失败，下面是上次读回的技能。</p>}
            {rows.length ? <ul className="flex min-w-0 flex-col">{rows.slice(0, shownRows).map(row => <Row key={row.key} row={row} />)}</ul>
              : <p className={quiet}><Icon name="star" size={16} filled={false} />运行时没有给这个职责加载任何技能。</p>}
            {rows.length > shownRows && <CollapsibleRow summary={`还有 ${rows.length - shownRows} 项`}><ul className="flex min-w-0 flex-col">{rows.slice(shownRows).map(row => <Row key={row.key} row={row} />)}</ul></CollapsibleRow>}
            {runtime.data && runtime.data.missing.length > 0 && <p className="text-caption text-warning">单独加入但没找到：{runtime.data.missing.join("、")}</p>}
            {runtime.data?.notes.map(note => <p key={note} className="text-caption text-muted-foreground">{note}</p>)}
          </>}
  </div>;
}

export function UsableMaterials({ projectId, session, dutyOf, rolesHrefOf, enabled, readFiles = [] }: {
  projectId: string; session: ObservedSession;
  /** Each duty's record as the page read it, and the way to its page. */
  dutyOf(roleId: string): DutyRead; rolesHrefOf(roleId: string): string | null;
  /** The column is on screen: the runtime is asked once the card has also come into view. */
  enabled: boolean;
  /** The files this conversation's steps read (newest first). */
  readFiles?: readonly { path: string; at: string | null }[];
}) {
  const ref = useRef<HTMLElement | null>(null);
  const settled = useSettled(ref);
  const seen = useSeen(ref, enabled && settled);
  return <section ref={ref} aria-label="它能用的资料" className={cn("session-usable-materials gap-1", panelCard)}>
    <h2 className={cn(panelCardHeading, "mb-1")}><Icon name="library" size={16} />它能用的资料</h2>
    {session.roles.length ? session.roles.map(role => <DutyMaterials key={role.id} projectId={projectId} session={session} role={role} duty={dutyOf(role.id)}
      rolesHref={rolesHrefOf(role.id)} enabled={enabled && seen} />)
      : <p className={quiet}><Icon name="document" size={16} filled={false} />没有绑定职责，没有职责说明和技能可列。</p>}
    {/* What it read lately: only what this conversation's read already shows (the steps' own words), so it says where it comes from. */}
    {readFiles.length > 0 && <ul className="flex min-w-0 flex-col" aria-label="最近读过的文件（这段对话里）">{readFiles.map(file => <li key={file.path} className={rowClass} data-material="read-file">
      <IconTile icon={<Icon name="clock" size={16} />} tone="teal" size={32} />
      <span className="min-w-0 flex-1 truncate text-small text-foreground" title={file.path}>{file.path.split("/").filter(Boolean).at(-1) ?? file.path}</span>
      <span className="shrink-0 text-caption text-muted-foreground" title={file.at ? `这段对话里读过 · ${date(file.at)}` : "这段对话里读过"}>这段对话里</span>
    </li>)}</ul>}
  </section>;
}
