import { z } from "zod";
import type { DocumentStatus, TaskState } from "@evoloop/contracts";
import { jumpResultLimit } from "@evoloop/contracts/object-jump";

export const searchTarget = z.strictObject({
  kind: z.enum(["session", "task", "document", "agent", "squad"]),
  id: z.string().min(1).max(500),
});
export type SearchTarget = z.infer<typeof searchTarget>;
export const searchKey = ({ kind, id }: SearchTarget) => `${kind}:${id}`;

export function recentSearches(text: string | null): SearchTarget[] {
  try {
    const parsed = searchTarget.array().max(5).safeParse(JSON.parse(text ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch { return []; }
}

export function visitedSearchTarget(recent: readonly SearchTarget[], target: SearchTarget): SearchTarget[] {
  const key = searchKey(target);
  return [target, ...recent.filter(item => searchKey(item) !== key)].slice(0, 5);
}

export interface SearchCache {
  recent: SearchTarget[];
  tasks: Array<{ id: string; title: string; state: TaskState; readAt: string }>;
  documents: Array<{ id: string; title: string; status: DocumentStatus; updatedAt: string | null }>;
}

const title = { id: z.uuid(), title: z.string().trim().min(1) };
const titleMatch = z.discriminatedUnion("kind", [
  z.object({ ...title, kind: z.literal("task"), state: z.enum(["todo", "in_progress", "done", "cancelled"]) }),
  z.object({ ...title, kind: z.literal("document") }),
]);
const count = z.int().nonnegative().nullable().catch(null);
const titles = z.object({ matches: z.array(z.unknown()), counts: z.object({ task: count, document: count }).catch({ task: null, document: null }) });

export type SearchTitleMatch = z.infer<typeof titleMatch>;
export interface SearchTitles {
  matches: SearchTitleMatch[];
  counts: { task: number | null; document: number | null };
  /** These kinds may have hit the service's limit before invalid rows were discarded. */
  possiblyCapped?: SearchTitleMatch["kind"][];
}

/** A malformed hit must not hide the titles that were returned correctly. */
export function readSearchTitles(value: unknown): SearchTitles | null {
  const parsed = titles.safeParse(value);
  if (!parsed.success) return null;
  const raw = parsed.data.matches, counts = parsed.data.counts;
  const matches = raw.flatMap(row => {
    const match = titleMatch.safeParse(row);
    return match.success ? [match.data] : [];
  });
  if (raw.length > 0 && matches.length === 0) return null;
  if (matches.length === raw.length) return { matches, counts };
  const received = { task: 0, document: 0 };
  let unknownKind = 0;
  for (const row of raw) {
    const kind = row && typeof row === "object" && "kind" in row ? row.kind : undefined;
    if (kind === "task" || kind === "document") received[kind]++;
    else unknownKind++;
  }
  const possiblyCapped = (["task", "document"] as const).filter(kind => received[kind] + unknownKind >= jumpResultLimit);
  return possiblyCapped.length ? { matches, counts, possiblyCapped } : { matches, counts };
}
