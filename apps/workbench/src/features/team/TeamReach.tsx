// The team page's last block, only once a project directory has been applied: who can message whom and who receives the result
// notices, straight from the team.yml in force. Without one the block is absent (the private file decides and no page reads it).
import { Icon, cn } from "@evoloop/ui";
import { pageCount, pageHeading, pagePanel, pageRow, pageSection } from "../../shared/ui/pageBlocks";
import { sessionHref } from "../sessions";
import type { ReachParty, ReachRow } from "./reachModel";

function Parties({ projectId, parties }: { projectId: string; parties: ReachParty[] }) {
  const chip = "inline-flex min-h-7 items-center rounded-full border border-line-strong px-2.5 text-label text-text-secondary";
  return <span className="flex min-w-0 flex-wrap gap-1.5">{parties.map((party, index) => party.sessionId
    ? <a key={index} href={sessionHref(projectId, `owned:${party.sessionId}`)} className={cn(chip, "no-underline outline-none hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]")}>{party.label}</a>
    : <span key={index} className={chip}>{party.label}</span>)}</span>;
}

export function TeamReach({ projectId, rows, version }: { projectId: string; rows: ReachRow[]; version: number }) {
  if (!rows.length) return null;
  return <section aria-labelledby="team-reach" className={pageSection} data-team-reach="">
    <h2 id="team-reach" className={pageHeading}>谁能给谁发消息 <span className={pageCount}>· 团队 YAML 第 {version} 版</span></h2>
    <div className={pagePanel}>{rows.map(row => <div key={row.key} data-reach-row="" className={cn(pageRow, "flex flex-wrap items-center gap-x-3 gap-y-2 py-3")}>
      <span className="min-w-0 flex-[2_1_20rem]"><Parties projectId={projectId} parties={row.from} /></span>
      {row.to.length > 0 && <Icon name="chevron-right" size={16} className="shrink-0 text-muted-foreground max-compact:rotate-90" />}
      <span className="min-w-0 flex-[2_1_20rem]"><Parties projectId={projectId} parties={row.to} /></span>
      <span className="flex shrink-0 flex-wrap gap-1.5 text-caption text-muted-foreground">{row.tags.join(" · ")}</span>
    </div>)}</div>
  </section>;
}
