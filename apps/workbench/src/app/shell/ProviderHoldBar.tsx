// The "运行受阻" bar above every page (docs/frontend/pages/inbox.md): one line that says what stopped, who is stopped and what the person
// has to do, with the way to the object. As the canvas draws it (board 外壳): a red banner with a line round it, the red dot, the sentence in
// full (it wraps, it is never cut) and 去处理. The line is the <summary> of a native <details>: open it lists the affected agents and the
// source layer (hold number, version, release command). On an affected agent's own page the sentence is heavier and is an alert. No command
// name, hold number or version appears in the line itself.
import { ChevronDown } from "lucide-react";
import type { ProviderHoldListing } from "@evoloop/contracts/provider-hold";
import { cn } from "@evoloop/ui";
import { SessionName } from "../../shared/ui/RecordName";
import { useHoldSentence } from "../../shared/ui/HoldSentence";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { holdFacts, holdIdentifiers, holdIsHere, holdSummary, holdTarget } from "../../shared/providerHoldPresentation";

export function ProviderHoldBar({ listing, projectId, route }: { listing: ProviderHoldListing | undefined; projectId: string; route: { section: string; session?: string | undefined } }) {
  const summary = holdSummary(listing);
  const line = useHoldSentence(projectId, summary);
  if (!summary || line === null) return null;
  const here = holdIsHere(summary, route);
  return <div data-ui="" className="px-4 pt-3 compact:px-8 compact:pt-5" data-provider-hold-bar="" data-here={here ? "true" : "false"}>
    <details className="group rounded-lg border border-[color-mix(in_srgb,var(--danger)_38%,var(--danger-soft))] bg-danger-soft">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-3 px-3.5 py-2 text-small [&::-webkit-details-marker]:hidden" data-provider-hold-line="">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive" />
        <span role={here ? "alert" : "status"} className={cn("min-w-0 flex-1 text-foreground", here && "font-semibold")} title={line}>{line}</span>
        <a href={holdTarget(projectId, summary)} className="shrink-0 whitespace-nowrap font-medium text-destructive hover:underline" data-provider-hold-link="">去处理</a>
        <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        <span className="sr-only">展开或收起详情</span>
      </summary>
      <div className="flex flex-col gap-2 px-3.5 pb-3 text-small text-text-secondary" data-provider-hold-detail="">
        <p className="m-0 text-foreground">{line}。</p>
        {summary.holds.map(hold => <p key={hold.id} className="m-0">{holdFacts(hold)}</p>)}
        {summary.sessionIds.length > 0 && <ul aria-label="受影响的智能体" className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
          {summary.sessionIds.map(id => <li key={id}><a className="text-primary hover:underline" href={`/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${id}`)}`}><SessionName projectId={projectId} sessionKey={`owned:${id}`} /></a></li>)}</ul>}
        <FullIdentifiers rows={holdIdentifiers(summary)} />
      </div>
    </details>
  </div>;
}
