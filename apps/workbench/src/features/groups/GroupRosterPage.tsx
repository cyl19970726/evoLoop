// 群名册 (`/groups`, canvas board GroupRoster, 2026-12-13): every group an assistant serves, its channel, 服务对象, 本群负责人 and health. From the
// top: one sentence, four figures, the filters, the table (groups in trouble first, then by 服务对象, five of each until 展开), and 接群. Opened
// from 团队; a group opens its own session's page. The rules live in groupModel.ts.
import * as React from "react";
import { useIsFetching } from "@tanstack/react-query";
import { Button, ErrorState, Icon, IconButton, Input, LoadingState, Notice, cn } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { errorText } from "../../shared/api";
import { queryKeys } from "../../shared/query";
import { href } from "../../shared/routes";
import { pageCount, pageHeading, pageLink, pageMuted, pageSection } from "../../shared/ui/pageBlocks";
import { AudienceChip, ChannelMark, GroupAvatar, GroupState, OwnerCell, ownerText } from "./GroupParts";
import {
  audienceText, audiences, byAttention, channelText, clock, countGroups, filterGroups, flaggedWords, groupLine, groupRowsShown, minutesText, monthDay, readGroup,
  rosterSentence, type AudienceFilter, type ChannelFilter, type GroupReading, type StateFilter,
} from "./groupModel";
import { useRoster } from "./groupReads";
import { groupHref } from "./TeamGroups";

export function GroupRosterPage({ context }: { context: MutationContext }) {
  const { projectId, principal } = context;
  const roster = useRoster(projectId);
  const busy = useIsFetching({ queryKey: queryKeys.project(projectId) }) > 0;
  const now = Date.now();
  const reread = () => void roster.refetch();
  const [channel, setChannel] = React.useState<ChannelFilter>("all");
  const [audience, setAudience] = React.useState<AudienceFilter>("all");
  const [state, setState] = React.useState<StateFilter>("all");
  const [query, setQuery] = React.useState("");

  const frame = (body: React.ReactNode, meta?: React.ReactNode) => <div data-ui="" data-groups-page="" className="mx-auto flex w-full max-w-[1168px] min-w-0 flex-col gap-6 px-4 py-6 compact:gap-8 compact:px-6 compact:py-10">
    <nav aria-label="位置" className="flex items-center gap-1.5 text-caption text-muted-foreground">
      <a href={href(projectId, "team")} className={cn(pageLink, "text-muted-foreground")}>团队</a><span aria-hidden="true">/</span><span className="text-text-secondary">群名册</span>
    </nav>
    <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h1 tabIndex={-1} className="m-0 text-title font-semibold text-foreground outline-none compact:text-display">群名册</h1>
      {meta}
      <span className="flex-1" />
      {roster.dataUpdatedAt > 0 && <span className={pageMuted}>读于{clock(new Date(roster.dataUpdatedAt).toISOString(), now)}</span>}
      <IconButton label="重新读取" onClick={reread} disabled={busy} icon={<Icon name="refresh" size={18} className={busy ? "animate-spin motion-reduce:animate-none" : undefined} />} />
    </header>
    {body}
  </div>;

  if (roster.isError && !roster.data) return frame(<ErrorState title="群名册这次没有读到" happened={errorText(roster.error)} next="稍后重试；一直读不到时，看服务是否在运行。"
    action={<Button size="compact" onClick={reread}>重新读取</Button>} />);
  if (roster.data === undefined) return frame(<LoadingState label="正在读取群名册" lines={4} />);
  if (roster.data === null) return frame(<Notice tone="waiting" title="这个服务还没有群名册">服务升级到带群名册的版本后，这里列出每个群的渠道、服务对象、本群负责人和健康。</Notice>);

  const readings = byAttention(roster.data.items.map(group => readGroup(group, now)));
  const counts = countGroups(readings);
  const nameOf = (actorId: string) => ownerText(actorId, principal.actorId);
  const shown = filterGroups(readings, { channel, audience, state, query }, nameOf);
  const flagged = shown.filter(reading => flaggedWords.has(reading.word));
  const first = (word: "you" | "take" | "stop") => counts.flagged.find(reading => reading.word === word);
  const tileOf = (word: "you" | "take" | "stop") => { const reading = first(word); return reading ? `${reading.group.label} · ${groupLine(reading, now, principal.actorId)}` : word === "you" ? "没有等你回的" : "没有"; };
  const filtersOn = channel !== "all" || audience !== "all" || state !== "all" || !!query.trim();

  return frame(<>
    <p className="m-0 max-w-[900px] text-body text-foreground compact:text-heading" data-groups-sentence="">{rosterSentence(counts, principal.actorId)}</p>
    {roster.isError && <p className="m-0 text-caption text-warning">这次重读没成功，下面是上次读到的，可能已经变了。</p>}
    <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 desktop:grid-cols-4" data-groups-tiles="">
      <Tile hot={counts.words.you > 0} label="等你" figure={String(counts.words.you)} unit="件" sub={tileOf("you")} />
      <Tile label="今天" figure={counts.customerMessages === null ? "—" : String(counts.customerMessages)} unit="条客户消息"
        sub={counts.replied === null ? "今天还没有群报数" : `回了 ${counts.replied}${counts.slowestMinutes !== null ? ` · 最慢 ${counts.slowestMinutes} 分钟（不算没回的）` : ""}`} />
      <Tile label="真人接管" figure={String(counts.words.take)} unit="个群" sub={tileOf("take")} />
      <Tile label="停住了" figure={String(counts.words.stop)} unit="个群" sub={tileOf("stop")} />
    </div>
    {readings.length > 0 && <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border border-border bg-raised px-4 py-3 shadow-card" role="group" aria-label="只看" data-groups-filters="">
      <Filter label="渠道" value={channel} set={setChannel} options={[["all", "全部", counts.total], ...counts.channels.map(item => [item.provider, channelText(item.provider), item.count] as [string, string, number])]} />
      <Filter label="服务对象" value={audience} set={value => setAudience(value as AudienceFilter)}
        options={[["all", "全部", counts.total], ...audiences.filter(item => counts.audiences[item]).map(item => [item, audienceText[item], counts.audiences[item]] as [string, string, number])]} />
      <Filter label="状态" value={state} set={value => setState(value as StateFilter)} options={[["all", "全部", counts.total], ["flagged", "出了状况", counts.flagged.length]]} />
      <label className="relative flex min-w-[200px] flex-1 items-center desktop:max-w-[220px] desktop:ml-auto">
        <Icon name="search" size={15} className="pointer-events-none absolute left-2.5 text-muted-foreground" />
        <Input type="search" aria-label="找群或负责人" placeholder="找群、找负责人" value={query} onChange={event => setQuery(event.target.value)} className="h-8 pl-8 text-label" />
      </label>
    </div>}
    <section aria-labelledby="groups-all" className={pageSection} id="groups-table">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id="groups-all" className={pageHeading}>{filtersOn ? "筛出的群" : "全部的群"}<span className={pageCount}> · {shown.length}</span></h2>
        <span className={pageMuted}>出了状况的排最前；其余按服务对象分组，每组最多先列 {groupRowsShown} 个</span>
      </div>
      {!readings.length ? <p className={cn(pageMuted, "m-0")}>群名册里还没有群。接一个群要先有它自己的会话和本群负责人，再由分工登记。</p>
        : !shown.length ? <p className={cn(pageMuted, "m-0")}>没有符合筛选的群。<Button variant="link" size="inline" onClick={() => { setChannel("all"); setAudience("all"); setState("all"); setQuery(""); }}>看全部</Button></p>
        : <div className="min-w-0 overflow-x-auto rounded-lg border border-border bg-raised shadow-card" data-groups-table="">
          <div className="min-w-[860px]" role="table" aria-label="群名册">
            <div role="row" className={cn(rowGrid, "border-b border-border py-2.5 text-caption text-muted-foreground")}>
              {["群", "服务对象", "本群负责人", "状态", "今天 客户 / 回复", "未回", "上次回复"].map(title => <span key={title} role="columnheader">{title}</span>)}
            </div>
            {flagged.length > 0 && <Group title="出了状况的" note={String(flagged.length)} rows={flagged} all context={{ projectId, readerId: principal.actorId, now }} />}
            {audiences.map(item => { const rows = shown.filter(reading => reading.group.audience === item && !flaggedWords.has(reading.word)); if (!rows.length) return null;
              const on = rows.filter(reading => reading.word === "on").length;
              const others = [...new Set(rows.filter(reading => reading.word !== "on").map(reading => reading.word))];
              const note = `${rows.length} · ${on === rows.length ? "都在岗" : [on ? `在岗 ${on}` : "", ...others.map(word => `${word === "trial" ? "试运行" : "暂停"} ${rows.filter(reading => reading.word === word).length}`)].filter(Boolean).join("，")}`;
              return <Group key={item} title={audienceText[item]} note={note} rows={rows} all={filtersOn} context={{ projectId, readerId: principal.actorId, now }} />; })}
          </div>
        </div>}
    </section>
    <Intake projectId={projectId} readings={readings} />
  </>, <span className="text-label text-primary">{counts.total} 个群 · {counts.channels.length} 个渠道</span>);
}

const rowGrid = "grid min-w-0 grid-cols-[minmax(0,2.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,0.5fr)_minmax(0,0.8fr)] items-center gap-x-4 px-4";

function Tile({ label, figure, unit, sub, hot = false }: { label: string; figure: string; unit: string; sub: string; hot?: boolean }) {
  return <div data-groups-tile={label} className={cn("flex min-w-0 flex-col gap-1 rounded-lg border px-4 py-3.5", hot ? "border-warning/40 bg-warning-soft" : "border-border bg-raised shadow-card")}>
    <span className={cn("text-caption", hot ? "text-warning" : "text-muted-foreground")}>{label}</span>
    <span className={cn("font-numeric text-display font-semibold tabular-nums", hot ? "text-warning" : "text-foreground")}>{figure} <span className="text-small font-normal">{unit}</span></span>
    <span className="text-caption text-text-secondary [overflow-wrap:anywhere]">{sub}</span>
  </div>;
}

function Filter({ label, value, set, options }: { label: string; value: string; set(value: string): void; options: [string, string, number][] }) {
  return <span className="flex flex-wrap items-center gap-1.5"><span className={pageMuted}>{label}</span>
    {options.map(([id, text, count]) => <Button key={id} size="compact" variant={value === id ? "secondary" : "ghost"} aria-pressed={value === id} onClick={() => set(id)}>
      {text} <span className="font-numeric tabular-nums text-muted-foreground">{count}</span></Button>)}
  </span>;
}

interface RowContext { projectId: string; readerId: string; now: number }

function Group({ title, note, rows, all, context }: { title: string; note: string; rows: GroupReading[]; all: boolean; context: RowContext }) {
  const [open, setOpen] = React.useState(false);
  const listed = all || open ? rows : rows.slice(0, groupRowsShown);
  const rest = rows.slice(listed.length);
  const restReplied = rest.reduce((sum, reading) => sum + (reading.today ? reading.group.health?.replied ?? 0 : 0), 0);
  return <div role="rowgroup" data-groups-group={title}>
    <div role="row" className="flex items-baseline gap-2 border-b border-border bg-sunken/60 px-4 py-2.5">
      <span role="cell" className="text-small font-semibold text-foreground">{title}</span><span role="cell" className={pageMuted}>{note}</span>
    </div>
    {listed.map(reading => <Row key={reading.group.id} reading={reading} context={context} />)}
    {rest.length > 0 && <div role="row" className="border-b border-border px-4 py-2.5 text-caption text-text-secondary">
      <span role="cell">另外 {rest.length} 个{rest.every(reading => reading.word === "on") ? "都在岗" : "没出状况"}，今天回了 {restReplied} 条。<Button variant="link" size="inline" onClick={() => setOpen(true)}>展开</Button></span>
    </div>}
  </div>;
}

function Row({ reading, context }: { reading: GroupReading; context: RowContext }) {
  const { group, word } = reading;
  const health = group.health;
  const line = groupLine(reading, context.now, context.readerId) || (group.state === "trial" && group.trialUntil ? `试运行到 ${monthDay(group.trialUntil)}` : "");
  return <div role="row" className={cn(rowGrid, "border-b border-border py-2.5 last:border-b-0", word === "you" && "bg-warning-soft")} data-groups-row={group.label} data-state={word}>
    <span role="cell" className="flex min-w-0 items-center gap-2.5">
      <GroupAvatar group={group} word={word} />
      <span className="flex min-w-0 flex-col">
        <a href={groupHref(context.projectId, reading, context.readerId, "群名册")} className="truncate font-medium text-foreground no-underline hover:underline">{group.label}</a>
        <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"><ChannelMark provider={group.provider} /><span className="truncate">{line}</span></span>
      </span>
    </span>
    <span role="cell"><AudienceChip audience={group.audience} /></span>
    <OwnerCell actorId={group.ownerActorId} readerId={context.readerId} />
    <span role="cell"><GroupState word={word} /></span>
    <span role="cell" className="text-small tabular-nums text-text-secondary" title={health && !reading.today ? `${monthDay(health.day)} 的数，今天还没报` : undefined}>
      {health && reading.today ? `${health.customerMessages} / ${health.replied}` : "—"}</span>
    <span role="cell" className={cn("text-small tabular-nums", health?.unanswered ? "text-warning" : "text-text-secondary")}
      title={reading.waitedMs !== null ? `最长等了 ${minutesText(reading.waitedMs)}` : undefined}>{health ? health.unanswered : "—"}</span>
    <span role="cell" className="text-small tabular-nums text-text-secondary">{clock(health?.lastReplyAt, context.now)}</span>
  </div>;
}

/** 接群 · 一次接一个: the groups on trial and when their trial ends, and the way to ask for the next one (a Task, which 分工 arranges). */
function Intake({ projectId, readings }: { projectId: string; readings: readonly GroupReading[] }) {
  const trial = readings.filter(reading => reading.group.state === "trial");
  return <section aria-labelledby="groups-intake" className={pageSection}>
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <h2 id="groups-intake" className={pageHeading}>接群<span className={pageCount}> · 一次接一个</span></h2>
      <span className={pageMuted}>由分工安排；上一个群有了被接受的结果，再接下一个</span>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border border-border bg-raised px-4 py-3.5 shadow-card" data-groups-intake={trial.length}>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {trial.length ? trial.map(reading => <div key={reading.group.id} className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2"><GroupState word="trial" /><span className="font-semibold text-foreground">{reading.group.label}</span><AudienceChip audience={reading.group.audience} /></span>
          <span className="text-small text-text-secondary">{reading.group.trialUntil ? `试运行到 ${monthDay(reading.group.trialUntil)}：` : "试运行中："}连续一天没有漏回，就算被接受。</span>
        </div>) : <span className="text-small text-text-secondary">现在没有在试运行的群。</span>}
      </div>
      <Button asChild variant="secondary" size="compact"><a href={href(projectId, "create-task")} data-groups-propose="">提一个要接的群</a></Button>
    </div>
  </section>;
}
