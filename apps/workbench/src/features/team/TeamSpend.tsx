// 团队页「花了多少」 (spend drawing of 2026-12-15, reports/spend-1215): one sentence, the seven days stacked by duty with the usual line, what
// today's amount is made of, the daily cap (没设 is a state of its own, never "no data"), the duty × day table that opens into each agent, and the
// definitions. One definition with the agent page (shared/spendPresentation): read (re-reading included) plus written, a day from 08:00 Beijing.
// Busy hours and the day's timeline are not drawn: the service has no read of them yet.
import * as React from "react";
import type { UsageOverview } from "@evoloop/contracts";
import { CollapsibleRow, cn } from "@evoloop/ui";
import { pageCount, pageHeading, pageMuted, pagePanel, pageSection } from "../../shared/ui/pageBlocks";
import { amountText, capReachedAt, spendDayNote, usualPhrase, type SpendCell, type SpendRow, type TeamSpend as Spend, type UsualTag } from "../../shared/spendPresentation";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";

export interface SpendLooks {
  /** The duty's colour (a CSS colour), the same as its agents' identity. */
  colorOf(dutyId: string | null): string;
  avatarOf(dutyId: string | null, size?: number): React.ReactNode;
}

const clock = (at: string | number) => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
/** The bars' own labels, in the unit the panel's title names: 亿 with one decimal once a day reaches 1 亿, otherwise whole 万. */
const barUnit = (top: number) => top >= 100_000_000 ? { name: "亿", text: (value: number) => (value / 100_000_000).toFixed(value >= 10_000_000 ? 1 : 2) }
  : { name: "万", text: (value: number) => String(Math.round(value / 10_000)) };

export function TeamSpendSection({ spend, usage, failed, looks }: { spend: Spend | null; usage: UsageOverview | null; failed: boolean; looks: SpendLooks }) {
  const observed = usage ? Date.parse(usage.observedAt) : NaN;
  const at = Number.isFinite(observed) ? clock(observed) : null;
  const dayStart = spend ? Date.parse(`${spend.days.at(-1)!.key}T00:00:00Z`) : NaN;
  const hours = Number.isFinite(dayStart) && Number.isFinite(observed) ? Math.max(0, (observed - dayStart) / 3_600_000) : null;
  return <section aria-labelledby="team-spend" id="team-spend-block" className={pageSection} data-team-spend="">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <h2 id="team-spend" className={pageHeading}>花了多少{spend && <span className={pageCount}> · 今天 {amountText(spend.today)} · 近 7 天 {amountText(spend.week)}</span>}</h2>
      {at && <span className="ml-auto rounded-full border border-border px-2.5 py-0.5 text-caption text-text-secondary" data-spend-cutoff="">截至今天 {at} · {spendDayNote}</span>}
    </div>
    {failed ? <p className="m-0 text-small text-text-secondary">用量这次没有读到，所以这里不写数。</p> : !spend || !usage ? <p className="m-0 text-small text-text-secondary">正在读用量…</p> : <>
      <p className="m-0 max-w-[900px] text-body text-foreground [overflow-wrap:anywhere]" data-spend-sentence="">{sentenceOf(spend, at)}</p>
      <div className="grid min-w-0 grid-cols-1 gap-3 desktop:grid-cols-[3fr_2fr]">
        <div className={cn(pagePanel, "flex flex-col gap-4 py-4")}>
          <DayStack spend={spend} looks={looks} hours={hours} />
          <Parts spend={spend} />
        </div>
        <Cap usage={usage} spend={spend} dayStart={dayStart} />
      </div>
      <DutyTable spend={spend} looks={looks} />
      <details className="group" data-spend-definitions="">
      <summary className="w-fit cursor-pointer rounded-sm text-label text-text-secondary outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)]">口径</summary>
      <dl className="m-0 mt-2 grid grid-cols-1 gap-x-8 gap-y-1.5 text-small text-text-secondary compact:grid-cols-2">
        <div><dt className="inline font-semibold text-foreground">用量：</dt><dd className="inline m-0">模型读进去的加写出来的，按模型自己的计数，不折成钱。读进去的里面包括重读前面读过的内容{spend.parts && spend.today ? `（今天占 ${Math.round(spend.parts.reread / spend.today * 100)}%）` : ""}，每日上限也按读进去的总数算。</dd></div>
        <div><dt className="inline font-semibold text-foreground">一天：</dt><dd className="inline m-0">北京时间 08:00 到第二天 08:00。“今天”{hours !== null ? `才过 ${Number(hours.toFixed(1))} 小时` : "还没过完"}；“平时”是前 6 天里有记录的那些天的平均。</dd></div>
        <div><dt className="inline font-semibold text-foreground">截止：</dt><dd className="inline m-0">{at ? `读于今天 ${at}（北京时间）。` : "读取时间没读到。"}每项职责是它名下所有智能体加起来。</dd></div>
      </dl>
      </details>
    </>}
  </section>;
}

function sentenceOf(spend: Spend, at: string | null): string {
  if (spend.today === null) return "今天还没有记下用量。";
  const ratio = spend.ratio, base = spend.usual !== null ? `前 6 天平均（${amountText(spend.usual)}）` : null;
  const against = ratio === null || !base ? "" : ratio >= 1.15 ? `，是${base}的 ${Number(ratio.toFixed(1))} 倍` : ratio <= 0.85 ? `，只有${base}的 ${Math.max(1, Math.round(ratio * 10))} 成` : `，和${base}差不多`;
  const head = `今天${at ? `到 ${at} ` : ""}用了 ${amountText(spend.today)}${against}。`;
  const more = spend.today !== null && spend.usual !== null && spend.today > spend.usual && spend.above.length
    ? `多出来的 ${amountText(spend.today - spend.usual)} 主要在${spend.above.map(item => `${item.name}（多 ${amountText(item.more)}）`).join("和")}。` : "";
  const fresh = spend.duties.filter(duty => duty.tag?.kind === "new" && duty.today !== null).slice(0, 1).map(duty => `${duty.name}今天新开，用了 ${amountText(duty.today)}。`).join("");
  return head + more + fresh;
}

function DayStack({ spend, looks, hours }: { spend: Spend; looks: SpendLooks; hours: number | null }) {
  const top = Math.max(1, ...spend.days.map(day => day.total ?? 0));
  const unit = barUnit(top);
  const avg = spend.usual;
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-label text-text-secondary">每天用了多少 <span className="text-muted-foreground">（{unit.name}）</span></span>
      <span className={pageMuted}>{avg !== null ? `虚线是前 6 天平均 ${amountText(avg)}` : "前 6 天没有记录"}{hours !== null ? ` · 今天才过 ${Number(hours.toFixed(1))} 小时` : ""}</span>
    </div>
    <div className="relative flex h-40 min-w-0 items-end gap-2 pt-5" role="img" data-spend-days=""
      aria-label={`近 7 天每天的用量：${spend.days.map(day => `${day.label} ${amountText(day.total)}`).join("、")}`}>
      {avg !== null && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 border-t border-dashed border-text-secondary/60" style={{ bottom: `calc(${avg / top} * (100% - 1.25rem))` }} data-spend-usual="" />}
      {spend.days.map((day, index) => { const last = index === spend.days.length - 1;
        return <span key={day.key} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className={cn("whitespace-nowrap text-caption tabular-nums", last ? "font-semibold text-foreground" : "text-text-secondary")}>{day.total === null ? "—" : unit.text(day.total)}</span>
          {day.total === null ? <span className="w-full border-t border-dashed border-figure-rest" data-no-reading="" />
            : <span className={cn("figure-grow-y flex w-full flex-col-reverse overflow-hidden rounded-t-sm", last && "outline outline-2 outline-offset-1 outline-running")}
              style={{ height: `${Math.max(2, day.total / top * 100)}%` }} data-now={last ? "" : undefined}>
              {day.byDuty.map(part => <span key={part.key} style={{ height: `${part.use / day.total! * 100}%`, backgroundColor: looks.colorOf(part.key.slice(5)) }} />)}
              {/* What the day's total has beyond the agents this read lists by duty: neutral, so the bar still adds up. */}
              {(() => { const rest = day.total! - day.byDuty.reduce((sum, part) => sum + part.use, 0); return rest > day.total! * 0.005 ? <span className="bg-figure-rest" style={{ height: `${rest / day.total! * 100}%` }} data-spend-rest="" /> : null; })()}
            </span>}
        </span>; })}
    </div>
    <div className="flex min-w-0 gap-2" aria-hidden="true">
      {spend.days.map((day, index) => <span key={day.key} className={cn("min-w-0 flex-1 text-center text-caption tabular-nums", index === spend.days.length - 1 ? "font-semibold text-primary" : "text-muted-foreground")}>{day.label}</span>)}
    </div>
    <ul className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1 p-0 text-caption text-text-secondary" aria-label="颜色对应的职责">
      {spend.duties.map(duty => <li key={duty.key} className="flex items-center gap-1.5"><span aria-hidden="true" className="size-2.5 rounded-(--radius-bar)" style={{ backgroundColor: looks.colorOf(duty.id) }} />{duty.name}</li>)}
      {spend.days.some(day => day.total !== null && day.total - day.byDuty.reduce((sum, part) => sum + part.use, 0) > day.total * 0.005)
        && <li className="flex items-center gap-1.5"><span aria-hidden="true" className="size-2.5 rounded-(--radius-bar) bg-figure-rest" />这次没分到职责的</li>}
    </ul>
  </div>;
}

function Parts({ spend }: { spend: Spend }) {
  const parts = spend.parts;
  if (!parts || !spend.today) return <p className="m-0 text-small text-text-secondary">今天的用量里重读、新读入和写出各多少，这次没有读到。</p>;
  const total = parts.reread + parts.fresh + parts.written;
  const rows = [
    { key: "reread", label: "重读前面读过的", value: parts.reread, className: "bg-figure-rest" },
    { key: "fresh", label: "新读入", value: parts.fresh, className: "bg-running" },
    { key: "written", label: "写出", value: parts.written, className: "bg-done" },
  ];
  const pct = (value: number) => { const raw = value / total * 100; return raw >= 10 ? `${Math.round(raw)}%` : `${Number(raw.toFixed(1))}%`; };
  return <div className="flex flex-col gap-2 border-t border-border pt-3" data-spend-parts="">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-label text-text-secondary">今天这 {amountText(spend.today)} 是什么</span>
    </div>
    <span role="img" aria-label={rows.map(row => `${row.label} ${pct(row.value)}`).join("，")} className="flex h-2.5 min-w-0 overflow-hidden rounded-full bg-border">
      {rows.map(row => <span key={row.key} className={cn("figure-grow-x", row.className)} style={{ width: `${row.value / total * 100}%`, minWidth: row.value > 0 ? 3 : 0 }} />)}
    </span>
    <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-caption text-text-secondary">
      {rows.map(row => <li key={row.key} className="flex items-center gap-1.5"><span aria-hidden="true" className={cn("size-2.5 rounded-(--radius-bar)", row.className)} />{row.label} <b className="font-semibold text-foreground">{pct(row.value)}</b> · {amountText(row.value)}</li>)}
    </ul>
  </div>;
}

function Cap({ usage, spend, dayStart }: { usage: UsageOverview; spend: Spend; dayStart: number }) {
  const budget = usage.budget;
  const observed = Date.parse(usage.observedAt);
  if (!budget.configured) {
    const { least, most } = spend;
    const span = least && most && most.use > least.use ? most.use - least.use : null;
    const place = (value: number) => span ? `${Math.min(100, Math.max(0, (value - least!.use) / span * 100))}%` : "50%";
    return <div className={cn(pagePanel, "flex flex-col gap-4 py-4")} data-spend-cap="unset">
      <span className="text-label text-text-secondary">每日上限</span>
      <div className="flex items-center gap-4">
        <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-full border-2 border-dashed border-figure-rest text-heading text-muted-foreground">—</span>
        <div className="flex min-w-0 flex-col gap-0.5"><b className="text-heading font-semibold text-foreground">没设上限</b><span className="text-small text-text-secondary">用多少都不会停，所以这里没有占比。</span></div>
      </div>
      {least && most && spend.today !== null && <div className="flex flex-col gap-2" data-spend-place="">
        <span className={pageMuted}>今天在近 7 天里的位置</span>
        <span role="img" aria-label={`近 7 天最少 ${amountText(least.use)}，最多 ${amountText(most.use)}，今天 ${amountText(spend.today)}`} className="relative block h-1.5 rounded-full bg-border">
          {spend.usual !== null && <span aria-hidden="true" className="absolute -top-1 h-3.5 w-px bg-text-secondary" style={{ left: place(spend.usual) }} />}
          <span aria-hidden="true" className="absolute -top-[3px] size-3 -translate-x-1/2 rounded-full bg-running" style={{ left: place(spend.today) }} />
        </span>
        <span className="flex justify-between gap-2 text-caption text-text-secondary">
          <span>最少 {amountText(least.use)} · {least.key === spend.days.at(-1)!.key ? "今天" : least.key.slice(5)}</span>
          {spend.usual !== null && <span>平均 {amountText(spend.usual)}</span>}
          <span className={most.key === spend.days.at(-1)!.key ? "text-primary" : undefined}>最多 {amountText(most.use)} · {most.key === spend.days.at(-1)!.key ? "今天" : most.key.slice(5)}</span>
        </span>
      </div>}
      <p className="m-0 text-small text-text-secondary">设了上限以后，这里换成占了多少和照今天的速度几点到；到了上限，{budget.pauseOrdinaryTurns ? "普通消息先停，任务照常做" : "只提醒，不停"}。</p>
    </div>;
  }
  const ratio = budget.ratio;
  const tone = budget.state === "exhausted" ? "text-destructive" : budget.state === "warning" ? "text-warning" : "text-foreground";
  const stroke = budget.state === "exhausted" ? "var(--destructive)" : budget.state === "warning" ? "var(--warning)" : "var(--running)";
  const limitText = budget.limitKind === "cost_usd" && budget.limit !== null ? `$${budget.limit.toFixed(2)}` : amountText(budget.limit);
  const usedText = budget.limitKind === "cost_usd" && budget.used !== null ? `$${budget.used.toFixed(2)}` : amountText(budget.used);
  const eta = budget.limitKind === "input_tokens" ? capReachedAt(budget.used, budget.limit, dayStart, observed) : null;
  const pct = ratio !== null ? Math.round(ratio * 100) : null;
  return <div className={cn(pagePanel, "flex flex-col gap-4 py-4")} data-spend-cap={budget.state}>
    <span className="text-label text-text-secondary">每日上限</span>
    {pct === null ? <p className="m-0 text-small text-text-secondary">{budget.limitKind === "cost_usd" && !budget.costComplete ? "上限按费用算，但有些用量没报费用，这次算不出占比。" : "占了多少这次没有读到。"}</p>
      : <div className="flex items-center gap-4">
        <span className="relative grid size-16 shrink-0 place-items-center" role="img" aria-label={`用了上限的 ${pct}%`}>
        <svg viewBox="0 0 36 36" className="absolute inset-0 size-full" aria-hidden="true">
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--border)" strokeWidth="3.5" />
          <circle cx="18" cy="18" r="15.5" fill="none" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" pathLength="100"
            strokeDasharray={`${Math.min(100, pct)} 100`} transform="rotate(-90 18 18)" className="figure-arc" />
        </svg>
        <span aria-hidden="true" className="relative text-label font-semibold tabular-nums text-foreground">{pct}%</span>
        </span>
        <div className="flex min-w-0 flex-col gap-0.5"><b className={cn("text-heading font-semibold", tone)}>用了上限的 {pct}%</b>
          <span className="text-small text-text-secondary">{usedText} / {limitText}{eta ? ` · ${eta}` : ""}</span></div>
      </div>}
    <p className="m-0 text-small text-text-secondary">{Math.round(budget.warningRatio * 100)}% 起变黄，到 100% 变红{budget.pauseOrdinaryTurns ? "：普通消息先停，任务照常做" : "：只提醒，不停"}；第二天 08:00 重新算。</p>
  </div>;
}

function tagView(tag: UsualTag) {
  if (!tag) return <span className={pageMuted}>—</span>;
  const mark = tag.kind === "up" ? "▲ " : tag.kind === "down" ? "▼ " : tag.kind === "same" ? "≈ " : "";
  return <span className={cn("inline-flex w-fit items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-caption",
    tag.kind === "new" ? "border-primary/40 text-primary" : "border-border text-text-secondary", "shrink-0")} data-spend-tag={tag.kind}>{mark}{tag.text}</span>;
}

function cellView(cell: SpendCell, top: number, color: string, today: boolean) {
  if ("none" in cell) return <span className={cn("grid h-8 place-items-center rounded-md text-caption text-muted-foreground", today && "outline outline-1 outline-running")}>{cell.none === "not-yet" ? "还没开" : "—"}</span>;
  const strength = Math.round(18 + 62 * Math.sqrt(cell.use / top));
  return <span className={cn("grid h-8 place-items-center rounded-md text-caption font-medium tabular-nums text-foreground", today && "outline outline-2 outline-running")}
    style={{ backgroundColor: `color-mix(in oklab, ${color} ${strength}%, transparent)` }}>{amountText(cell.use)}</span>;
}

const columns = "grid min-w-0 grid-cols-[minmax(0,1fr)_repeat(7,60px)_176px_116px] items-center gap-1.5";

function DutyTable({ spend, looks }: { spend: Spend; looks: SpendLooks }) {
  const wide = useMediaQuery("(min-width: 1100px)");
  const top = Math.max(1, ...spend.duties.flatMap(duty => duty.cells.map(cell => "use" in cell ? cell.use : 0)));
  const weekTop = Math.max(1, ...spend.duties.map(duty => duty.week));
  return <div className={cn(pagePanel, "flex flex-col gap-3 py-4")} data-spend-table="">
    <span className="text-label text-text-secondary">每项职责每天用了多少 · 近 7 天</span>
    {!spend.duties.length ? <p className="m-0 text-small text-text-secondary">这 7 天还没有按职责记下的用量。</p> : wide ? <div className="flex min-w-0 flex-col gap-1.5" role="table" aria-label="每项职责每天用了多少">
      <div className={cn(columns, "pl-[18px] text-caption text-muted-foreground")} role="row">
        <span role="columnheader">职责</span>
        {spend.days.map((day, index) => <span key={day.key} role="columnheader" className={cn("text-center", index === spend.days.length - 1 && "font-semibold text-primary")}>{day.label}</span>)}
        <span role="columnheader">今天比平时</span><span role="columnheader">近 7 天合计</span>
      </div>
      {spend.duties.map(duty => <CollapsibleRow key={duty.key} className="gap-1.5" triggerClassName="w-full self-stretch text-foreground hover:text-foreground"
        summary={<span className={cn(columns, "w-full")} role="row" data-spend-duty={duty.name}>{rowCells(duty, spend, looks, top, weekTop, true, looks.avatarOf(duty.id))}</span>}>
        <div className="flex flex-col gap-1.5">{duty.agents.map(agent => <div key={agent.key} className={columns} role="row" data-spend-agent={agent.name}>{rowCells(agent, spend, looks, top, weekTop, false, looks.avatarOf(duty.id, 18), duty.id)}</div>)}</div>
      </CollapsibleRow>)}
      <div className={cn(columns, "border-t border-border pl-[18px] pt-2 text-small")} role="row">
        <b className="font-semibold" role="cell">全部</b>
        {spend.days.map((day, index) => <span key={day.key} role="cell" className={cn("text-center tabular-nums", index === spend.days.length - 1 ? "font-semibold text-foreground" : "text-text-secondary")}>{amountText(day.total).replace("没有记录", "—")}</span>)}
        <span role="cell">{tagView(spend.ratio !== null ? { kind: spend.ratio >= 1.15 ? "up" : spend.ratio <= 0.85 ? "down" : "same", text: (usualPhrase(spend.ratio) ?? "").replace(/^是/, "") } : null)}</span>
        <b className="font-semibold tabular-nums" role="cell">{amountText(spend.week)}</b>
      </div>
    </div> : <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {spend.duties.map(duty => <li key={duty.key} className="rounded-md border border-border px-3 py-2.5" data-spend-duty={duty.name}>
        <CollapsibleRow className="gap-2" triggerClassName="w-full self-stretch text-foreground hover:text-foreground [&>svg:first-child]:hidden" summary={<span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex min-w-0 items-center gap-2">{looks.avatarOf(duty.id)}<b className="min-w-0 flex-1 truncate text-small font-semibold">{duty.name}</b>{duty.agents.length > 1 && <span className={pageMuted}>{duty.agents.length} 个</span>}
            <MiniBars cells={duty.cells} color={looks.colorOf(duty.id)} /></span>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 pl-[30px]">
            <b className="text-title font-semibold tabular-nums text-foreground" data-spend-today="">{amountText(duty.today)}</b>
            <span className="text-caption text-muted-foreground">今天 · 近 7 天 {amountText(duty.week)} · {Math.round(duty.share * 100)}%</span>
            <span className="ml-auto">{tagView(duty.tag)}</span>
          </span>
        </span>}>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 pl-3">{duty.agents.map(agent => <li key={agent.key} className="flex min-w-0 items-center gap-2 text-caption text-text-secondary" data-spend-agent={agent.name}>
            {looks.avatarOf(duty.id, 16)}<span className="min-w-0 flex-1 truncate text-foreground">{agent.name.startsWith(`${duty.name} · `) ? agent.name.slice(duty.name.length + 3) : agent.name}</span>
            <span className="tabular-nums">{amountText(agent.today)}</span></li>)}</ul>
        </CollapsibleRow>
      </li>)}
    </ul>}
  </div>;
}

function rowCells(row: SpendRow, spend: Spend, looks: SpendLooks, top: number, weekTop: number, duty: boolean, avatar: React.ReactNode, dutyId: string | null = row.id) {
  const color = looks.colorOf(dutyId);
  const max = Math.max(row.today ?? 0, row.usual ?? 0, 1);
  return <>
    <span role="cell" className={cn("flex min-w-0 items-center gap-2 text-left", duty ? "text-small font-semibold text-foreground" : "pl-6 text-small text-text-secondary")}>{avatar}<span className="min-w-0 truncate">{row.name}</span></span>
    {row.cells.map((cell, index) => <span key={index} role="cell">{cellView(cell, top, color, index === spend.days.length - 1)}</span>)}
    <span role="cell" className="flex min-w-0 items-center gap-2">
      {row.today !== null && <span aria-hidden="true" className="relative block h-1.5 w-12 shrink-0 rounded-full bg-border">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${row.today / max * 100}%`, backgroundColor: color }} />
        {row.usual !== null && <span className="absolute -top-1 h-3.5 w-px bg-foreground" style={{ left: `${row.usual / max * 100}%` }} />}
      </span>}
      {tagView(row.tag)}
    </span>
    <span role="cell" className="flex min-w-0 items-center gap-2 text-caption tabular-nums text-text-secondary">
      {duty && <span aria-hidden="true" className="block h-1.5 w-8 shrink-0 rounded-full bg-border"><span className="block h-full rounded-full" style={{ width: `${row.week / weekTop * 100}%`, backgroundColor: color }} /></span>}
      <span className={duty ? "text-foreground" : undefined}>{amountText(row.week)}{duty ? ` · ${Math.round(row.share * 100)}%` : ""}</span>
    </span>
  </>;
}

function MiniBars({ cells, color }: { cells: SpendCell[]; color: string }) {
  const top = Math.max(1, ...cells.map(cell => "use" in cell ? cell.use : 0));
  return <span aria-hidden="true" className="flex h-5 w-[70px] shrink-0 items-end gap-0.5">
    {cells.map((cell, index) => "use" in cell
      ? <span key={index} className="min-w-0 flex-1 rounded-(--radius-bar)" style={{ height: `${Math.max(8, cell.use / top * 100)}%`, backgroundColor: color, opacity: index === cells.length - 1 ? 1 : 0.55 }} />
      : <span key={index} className="min-w-0 flex-1 border-t border-dashed border-figure-rest" />)}
  </span>;
}
