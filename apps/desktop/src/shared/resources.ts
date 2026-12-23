/**
 * Everything a page can read, by name. The page names a resource; the path it is read from is known only to the main process
 * (main/resources.ts), so a page can never ask for an arbitrary address with the person's token.
 * To add one: a line in `resourceTypes` below, a line in main/resources.ts (path, version, which events make it stale), and its test.
 */
import { z } from "zod";
import type { DocumentDetail, Document, Goal, Page, Stage, Task, TaskDetail, DiscussionRecord } from "@evoloop/contracts";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { TeamView } from "./team";

export interface ResourceTypes {
  /** What waits for this person. */
  decisions: DecisionsForMe;
  /** The agents of the project and what each is doing. */
  team: TeamView;
  /** One page, in the order of the random IDs: not the newest. `nextCursor` not null: there are more than these. */
  tasks: Page<Task>;
  task: TaskDetail;
  documents: Page<Document>;
  document: DocumentDetail;
  goals: Page<Goal>;
  goal: Goal;
  stages: Stage[];
  role: RoleRecord;
  discussion: DiscussionRecord;
  /** `id` is the Session's id, not its key. */
  session: SessionSnapshot;
}
export type ResourceName = keyof ResourceTypes;

/** Read by itself, without an id. */
export const listNames = ["decisions", "team", "tasks", "documents", "goals", "stages"] as const satisfies readonly ResourceName[];
/** Read for one object. */
export const objectNames = ["task", "document", "goal", "role", "discussion", "session"] as const satisfies readonly ResourceName[];
export type ListName = (typeof listNames)[number];
export type ObjectName = (typeof objectNames)[number];

export const resourceRef = z.union([
  z.strictObject({ name: z.enum(listNames) }),
  z.strictObject({ name: z.enum(objectNames), id: z.uuid() }),
]);
export type ResourceRef = z.infer<typeof resourceRef>;
/** The key a resource is stored under: its id, or "" for a list. */
export const refKey = (ref: ResourceRef): string => "id" in ref ? ref.id.toLowerCase() : "";
