import { useMemo } from "react";
import { plainNames } from "../actorNames";
import { refHits, refTarget, useRefAnswers } from "../refLinks";
import { href } from "../routes";
import { legacyWorkbenchRoute } from "../ui/legacyWorkbenchLink";
import { markdownFor } from "../ui/markdownContent";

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
  // One line beside 看完整说明 (对话与确认): the label, then the links.
  return <div data-decision-evidence="" className="flex min-w-0 flex-wrap items-baseline gap-x-2">
    <span className="text-label text-muted-foreground">依据</span>
    <ul className="m-0 flex min-w-0 list-none flex-wrap gap-x-3 gap-y-1 p-0 text-label">
      {[...links].map(([to, name]) => <li key={to} className="min-w-0"><a className="rounded-sm text-primary hover:underline focus-visible:shadow-[var(--focus-ring)]" href={to}>{plainNames(name)}</a></li>)}
    </ul>
  </div>;
}
