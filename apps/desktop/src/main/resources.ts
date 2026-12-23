import type { Goal, Page } from "@evoloop/contracts";
import type { StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { ResourceName, ResourceRef } from "../shared/resources";
import { projectPath, type Api } from "./api";
import { readTeam } from "./team";
import { readClosings, readOpenWork } from "./today";

interface Source {
  read(api: Api, projectId: string, id: string): Promise<unknown>;
  /** The object's version inside the answer, so an event about a version already here is not read twice. Absent: every event makes it stale. */
  version?(body: never): number | null;
}
/** `id` is a UUID here: the page's request was checked before it came this far. */
const from = (path: (id: string) => string): Source["read"] => (api, projectId, id) => api.read(projectPath(projectId, path(id)));

/** All goals, up to 500: a first page of 50 in the order of random IDs leaves out any one of them. */
const readGoals: Source["read"] = async (api, projectId) => {
  const items: Goal[] = [];
  let cursor = "", next: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const answer: Page<Goal> = await api.read(projectPath(projectId, `/goals?limit=50${cursor}`));
    items.push(...answer.items); next = answer.nextCursor;
    if (!next) break;
    cursor = `&cursor=${encodeURIComponent(next)}`;
  }
  return { items, nextCursor: next };
};
const timeZone = () => encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);

/** Where each name is read from. The only list of read paths. */
export const sources: Record<ResourceName, Source> = {
  decisions: { read: from(() => "/decisions-for-me") },
  team: { read: readTeam },
  tasks: { read: from(() => "/tasks?limit=100") },
  // Deliveries, reviews and assignments of a Task are reported as `task` without raising its version: always read again.
  task: { read: from(id => `/tasks/${id}`) },
  documents: { read: from(() => "/documents?limit=100") },
  document: { read: from(id => `/documents/${id}`), version: (body: { document: { version: number } }) => body.document.version },
  goals: { read: readGoals },
  goal: { read: from(id => `/goals/${id}`), version: (body: { version: number }) => body.version },
  stages: { read: from(() => "/stages") },
  milestones: { read: from(() => `/stages/milestones?timeZone=${timeZone()}`) },
  openWork: { read: readOpenWork },
  closings: { read: (api, projectId) => readClosings(api, projectId) },
  role: { read: from(id => `/roles/${id}`), version: (body: { version: number }) => body.version },
  discussion: { read: from(id => `/discussions/${id}`) },
  session: { read: from(id => `/session-work/${encodeURIComponent(`owned:${id}`)}`) },
};

export interface Affected { ref: ResourceRef; /** Null: stale whatever is stored. */ version: number | null }

/** What one stored event makes stale (the table in docs/architecture/project-events.md, section 3). */
export function affectedBy(event: StoredProjectEvent): Affected[] {
  const stale = (...refs: ResourceRef[]): Affected[] => refs.map(ref => ({ ref, version: null }));
  const session = (id: string | null) => id ? stale({ name: "session", id }) : [];
  if (event.kind === "decision.changed") return [...stale({ name: "decisions" }), ...session(event.sessionId)];
  if (event.kind === "session.state") return session(event.sessionId);
  const { objectId: id, revision: version } = event;
  switch (event.objectType) {
    // A Task's state, phase or place in a stage: each of the three readings of 今天 is made of these. Nothing else makes all three stale.
    case "task": return stale({ name: "task", id }, { name: "tasks" }, { name: "openWork" }, { name: "closings" }, { name: "milestones" });
    case "document": return [{ ref: { name: "document", id }, version }, ...stale({ name: "documents" })];
    case "goal": return [{ ref: { name: "goal", id }, version }, ...stale({ name: "goals" })];
    case "stage": return stale({ name: "stages" }, { name: "milestones" }, { name: "decisions" });
    case "role": return [{ ref: { name: "role", id }, version }, ...stale({ name: "team" }, { name: "decisions" })];
    case "discussion": return stale({ name: "discussion", id }, { name: "decisions" });
    case "seat": return stale({ name: "team" });
    case "session": return stale({ name: "session", id }, { name: "team" });
    case "message": case "direct_input": case "run": return session(event.sessionId);
    default: return [];
  }
}
