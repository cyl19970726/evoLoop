import { useMemo } from "react";
import { plainNames } from "../../shared/actorNames";
import { refHits, refTarget, useRefAnswers } from "../../shared/refLinks";
import { href } from "../../shared/routes";
import { legacyWorkbenchRoute } from "../../shared/ui/legacyWorkbenchLink";
import { markdownFor } from "../../shared/ui/markdownContent";

function writtenLinks(source: string, projectId: string) {
  const markdown = markdownFor(projectId, true);
  const links = new Map<string, string>();
  for (const block of markdown.parse(source, {})) {
    let target = "", name = "";
    for (const token of block.children ?? []) {
      if (token.type === "link_open") { target = token.attrGet("href") ?? ""; name = ""; }
      else if (target && token.type === "link_close") {
        const normalized = legacyWorkbenchRoute(target, projectId) ?? target.replace(/^#(?=\/p\/)/u, "");
        if (normalized.startsWith("/") || /^https?:\/\//i.test(normalized)) links.set(normalized, name.trim() || normalized);
        target = "";
      } else if (target) name += token.content;
    }
  }
  return links;
}

export function DecisionEvidence({ projectId, taskId, source }: { projectId: string; taskId: string | null; source: string }) {
  const written = useMemo(() => writtenLinks(source, projectId), [source, projectId]);
  const keys = useMemo(() => [...new Set(refHits(source).map(hit => hit.key))], [source]);
  const read = useRefAnswers(projectId, keys);
  const links = new Map(written);
  for (const key of keys) {
    const result = read(key);
    const target = result?.kind === "one" ? refTarget(projectId, key, result) : null;
    if (target && !links.has(target.href)) links.set(target.href, target.description);
  }
  if (taskId) {
    const task = href(projectId, "task", taskId);
    if (!links.has(task)) links.set(task, "关联任务");
  }
  if (!links.size) return null;
  return <div data-decision-evidence="" className="min-w-0">
    <p className="m-0 text-label text-muted-foreground">依据</p>
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-label max-compact:flex-col">
      {[...links].map(([to, name]) => <li key={to} className="min-w-0"><a className="rounded-sm text-primary hover:underline focus-visible:shadow-[var(--focus-ring)]" href={to}>{plainNames(name)}</a></li>)}
    </ul>
  </div>;
}
