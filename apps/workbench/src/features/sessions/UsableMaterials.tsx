// 它能用的资料: the first card of the 资料库 tab (tools/design-canvas AgentE). Rows with a tile each: the duty's description
// (to the duty's page, with its version) and what the duty's runtime loads now. The runtime is asked on every read, so the
// card reads it only while it is shown (the tab is open and the column is on screen); loading and failure are said in words.
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { CollapsibleRow, Icon, IconTile, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { roleClient } from "../../shared/roleClient";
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

export function UsableMaterials({ projectId, session, duty, rolesHref, enabled }: {
  projectId: string; session: ObservedSession; duty: DutyRead; rolesHref: string | null;
  /** The tab is open and the column is on screen: only then is the runtime asked. */
  enabled: boolean;
}) {
  const role = session.roles[0];
  // The same read the composer's "/" menu makes, under the same key: one answer for both.
  const roleId = session.kind === "owned" ? role?.id : undefined;
  const runtime = useProjectQuery(projectId, ["roles", roleId, "runtime"], async () => {
    const view = await roleClient("", projectId).runtime(roleId!);
    if (view.projectId !== projectId || view.roleId !== roleId) throw new Error("运行时响应与当前职责不符");
    return view;
  }, { enabled: enabled && !!roleId, retry: false });
  const rows = runtime.data ? runtimeMaterials(runtime.data) : [];
  return <section aria-label="它能用的资料" className={cn("session-usable-materials gap-1", panelCard)}>
    <h2 className={cn(panelCardHeading, "mb-1")}><Icon name="library" size={16} />它能用的资料</h2>
    {role ? <div className={rowClass} data-material="duty">
      <IconTile icon={<Icon name="document" size={16} />} tone="blue" size={32} />
      {rolesHref ? <a className="min-w-0 flex-1 truncate rounded-sm text-small text-foreground outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" href={rolesHref} title={role.responsibility || role.title}>职责说明 · {role.title}</a>
        : <span className="min-w-0 flex-1 truncate text-small text-foreground">职责说明 · {role.title}</span>}
      <span className="shrink-0 text-caption text-muted-foreground">{dutyVersionText(duty)}</span>
    </div> : <p className={quiet}><Icon name="document" size={16} filled={false} />没有绑定职责，没有职责说明和技能可列。</p>}
    {role && (session.kind !== "owned" ? <p className="text-caption text-muted-foreground">外部接入的智能体，加载什么技能不由这里的运行时决定，这里读不到。</p>
      : runtime.isPending ? <p role="status" className="text-caption text-muted-foreground">正在向运行时读取它加载的技能…</p>
        : runtime.isError && !runtime.data ? <p role="alert" className="text-caption text-destructive">技能没有读到：{errorText(runtime.error)}</p>
          : <>
            {runtime.isError && <p className="text-caption text-warning">重新读取失败，下面是上次读回的技能。</p>}
            {rows.length ? <ul className="flex min-w-0 flex-col">{rows.slice(0, shownRows).map(row => <Row key={row.key} row={row} />)}</ul>
              : <p className={quiet}><Icon name="star" size={16} filled={false} />运行时没有给这个职责加载任何技能。</p>}
            {rows.length > shownRows && <CollapsibleRow summary={`还有 ${rows.length - shownRows} 项`}><ul className="flex min-w-0 flex-col">{rows.slice(shownRows).map(row => <Row key={row.key} row={row} />)}</ul></CollapsibleRow>}
            {runtime.data && runtime.data.missing.length > 0 && <p className="text-caption text-warning">单独加入但没找到：{runtime.data.missing.join("、")}</p>}
            {runtime.data?.notes.map(note => <p key={note} className="text-caption text-muted-foreground">{note}</p>)}
          </>)}
  </section>;
}
