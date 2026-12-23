import type { StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { ResourceName, ResourceRef } from "../shared/resources";
import { projectPath, type Api } from "./api";
import { readTeam } from "./team";

interface Source {
  read(api: Api, projectId: string, id: string): Promise<unknown>;
  /** The object's version inside the answer, so an event about a version already here is not read twice. Absent: every event makes it stale. */
  version?(body: never): number | null;
}
/** `id` is a UUID here: the page's request was checked before it came this far. */
const from = (path: (id: string) => string): Source["read"] => (api, projectId, id) => api.read(projectPath(projectId, path(id)));

/** Where each name is read from. The only list of read paths. */
export const sources: Record<ResourceName, Source> = {
  decisions: { read: from(() => "/decisions-for-me") },
  team: { read: readTeam },
  tasks: { read: from(() => "/tasks?limit=100") },
  // Deliveries, reviews and assignments of a Task are reported as `task` without raising its version: always read again.
  task: { read: from(id => `/tasks/${id}`) },
  documents: { read: from(() => "/documents?limit=100") },
  document: { read: from(id => `/documents/${id}`), version: (body: { document: { version: number } }) => body.document.version },
  goals: { read: from(() => "/goals?limit=50") },
  goal: { read: from(id => `/goals/${id}`), version: (body: { version: number }) => body.version },
  stages: { read: from(() => "/stages") },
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
    case "task": return stale({ name: "task", id }, { name: "tasks" });
    case "document": return [{ ref: { name: "document", id }, version }, ...stale({ name: "documents" })];
    case "goal": return [{ ref: { name: "goal", id }, version }, ...stale({ name: "goals" })];
    case "stage": return stale({ name: "stages" }, { name: "decisions" });
    case "role": return [{ ref: { name: "role", id }, version }, ...stale({ name: "team" }, { name: "decisions" })];
    case "discussion": return stale({ name: "discussion", id }, { name: "decisions" });
    case "seat": return stale({ name: "team" });
    case "session": return stale({ name: "session", id }, { name: "team" });
    case "message": case "direct_input": case "run": return session(event.sessionId);
    default: return [];
  }
}
