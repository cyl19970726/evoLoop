/**
 * Everything a page can read, by name. The page names a resource; the path it is read from is known only to the main process
 * (main/resources.ts), so a page can never ask for an arbitrary address with the person's token.
 * To add one: a line in `resourceTypes` below, a line in main/resources.ts (path, version, which events make it stale), and its test.
 */
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { z } from "zod";
import type { DocumentDetail, Document, Goal, Page, Stage, Task, TaskDetail, TaskRevision, TaskState, DiscussionRecord, TaskAttentionFollowUp } from "@evoloop/contracts";
import type { Handoff } from "@evoloop/contracts/team";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { CapabilityTrial } from "@evoloop/contracts/capabilities";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { RoleSettingsRevision } from "@evoloop/contracts/role-settings";
import type { TeamSkillsView } from "@evoloop/contracts/role-skills";
import type { NativeInputView, SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
import type { PullRequestsView } from "@evoloop/contracts/pull-requests";
import type { OwnSession, OwnSessionOptions } from "@evoloop/contracts/own-sessions";
import type { SeatDetail, SeatMessage } from "@evoloop/contracts/seats";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { SessionLineEntry } from "@evoloop/contracts/session-line";
import type { StageProjection } from "@evoloop/contracts/stage-projection";
import type { GoalMap } from "./goal-map";
import type { RoleStanding } from "./abilities";
import type { TeamView } from "./team";
import type { HostHealth } from "./health";
import type { StandsAt } from "./steps";
import type { TeamFile } from "./heard";
import type { Told } from "./told";
import type { DocShelf } from "./docs";
import type { RoutineHealth } from "@evoloop/contracts/routine-health";
import type { SubscriptionsToday } from "@evoloop/contracts/subscriptions";
import type { Occurrence, ScheduleDefinition } from "@evoloop/contracts/scheduling";
import type { TeamDay } from "./team-day";

export interface OpenWork {
  /** The most urgent first: at most 1000. */
  tasks: Array<{ id: string; title: string; owner: string | null; state: TaskState; /** Where it stands among the five steps. */ at: StandsAt;
    /** The days set on it for beginning and for being due. Absent: none set. */ planned?: { startAt?: string; dueAt?: string } }>;
  /** There are more than these: no number counted here is a total. */
  more: boolean;
}
export interface DayClosings {
  /** The day it was read for, `YYYY-MM-DD`, and the zone that day was counted in. On another day, or in another zone, it says nothing. */
  day: string;
  zone: string;
  /** Done now and done today, newest first. */
  tasks: Array<{ id: string; title: string; at: string }>;
  /** How many Tasks were made today, whatever became of them. */
  came: number;
  /** The day has more events than are read (20000): the list is not the whole day. */
  more: boolean;
}

export interface ResourceTypes {
  /** What waits for this person. */
  decisions: DecisionsForMe;
  /** The agents of the project and what each is doing. */
  team: TeamView;
  /** One page, in the order of the random IDs: not the newest. `nextCursor` not null: there are more than these. */
  tasks: Page<Task>;
  task: TaskDetail;
  /** Which Session has the Task. `id` is the Task's. `assignment` null: it was given to none. */
  taskAssignment: { assignment: TaskSessionAssignment | null };
  /** Every time it was given to a Session, taken on or taken back, the latest first. `id` is the Task's. `nextCursor` not null: there is more than this. */
  taskAssignmentHistory: { items: TaskSessionAssignment[]; nextCursor: string | null };
  /** The Task's place in a managed Session's queue, where it may wait before anybody has it. `id` is the Task's. `entry` null: it is in none. */
  taskLine: { entry: Pick<SessionLineEntry, "state" | "suspendReason"> | null };
  /**
   * The pull requests its Deliveries name, as the service last read them from their host (`fetchedAt`, `stale`). `id` is the Task's. A merge or a check there is no event
   * here: a page that shows them asks again (`resource.refresh`), at most every 15 seconds, the service does not read more often itself.
   */
  taskPullRequests: PullRequestsView;
  /** Every wording the Task has had, oldest first: when work started is only here. */
  taskRevisions: Array<{ revision: TaskRevision }>;
  /** Every step of the Task's personal hand-offs, newest first: an answer writes its own words over what was handed over. */
  taskHandoffs: { items: Handoff[]; nextCursor?: number | null };
  /** One Task's row of the work index, as the list has it: what it must wait for before it is tried, why it does not count as waiting for its reader, and whether anybody has it. */
  taskWork: LeaderWorkTask;
  /** What was last written on how the Task is being seen to, by whom, and when it is looked at again. `followUp` null: nothing was. */
  taskFollowUp: { followUp: Pick<TaskAttentionFollowUp, "actionTaken" | "nextCheckAt" | "publication" | "actorId" | "updatedAt"> & Partial<Pick<TaskAttentionFollowUp, "reason">> | null };
  /** What the service told somebody of it. `id` is the Task's. No event says that a notice arrived. */
  taskTold: Told;
  documents: Page<Document>;
  document: DocumentDetail;
  /** The documents under the tabs of 文档, read by kind (main/docs.ts). */
  docShelf: DocShelf;
  /** Every routine of the project: when it runs next, how it last went, what is overdue (日程). No event tells of it: read now and then. */
  routines: RoutineHealth;
  /** The registered schedules as they stand: who does each and what is done each time. */
  schedules: ScheduleDefinition[];
  /** Every record of one schedule, oldest first; the service refuses past a thousand. */
  occurrences: Occurrence[];
  /** At most 500, in the order of their random IDs; `nextCursor` not null: there are more. */
  goals: Page<Goal>;
  goal: Goal;
  stages: Stage[];
  /** Every stage with the count of its Tasks; the service gives them all at once. */
  milestones: StageProjection;
  /** Goals, stages and every Task with where it stands. The sidebar counts from it and 目标与任务 is drawn from it. */
  goalMap: GoalMap;
  openWork: OpenWork;
  closings: DayClosings;
  /** What each agent was at today, and when. */
  teamDay: TeamDay;
  /** Who signs with which identity, and who belongs together. Empty where nothing was written of the team. */
  teamFile: TeamFile;
  /** The first line of one message between them. `id` is the message's. */
  messageWords: { words: string };
  /** The disk and the backup of the computer the service is on. */
  health: HostHealth;
  /** How much of each plan was used today and who answers now. `none`: not known here, and nothing is drawn. */
  subscriptions: SubscriptionsToday;
  role: RoleRecord;
  /** What a role was really tried at, the newest trial first, at most 100. `id` is the role's. */
  roleTrials: { items: CapabilityTrial[] };
  /** What the service still holds that a role cannot do, and what it would run it on. `id` is the role's. */
  roleStanding: RoleStanding;
  /** The skills given to each role by name, and those of them that are not there. */
  roleSkills: TeamSkillsView;
  /** What each role is set to, and with it what it needs. One that was never set is not there. */
  roleSettings: { items: Array<Pick<RoleSettingsRevision, "roleId" | "spec">> };
  discussion: DiscussionRecord;
  /** `id` is the Session's id, not its key. */
  session: SessionSnapshot;
  /** Why the service holds a Session after a stop, if it does. `id` is the Session's id. */
  recovery: { /** False: the service would refuse this reader's stop, so none is offered. */ mayInterrupt?: false; gate: SessionRecoveryGate | null; /** The Task it stopped in. Null: none. Left out: not read. */ causeTaskId?: string | null; /** Whether somebody asked for that Turn to be stopped, which is not that it did stop. Left out with the Task. */ halted?: boolean; hold: { code: string; reason: string | null; /** Null: the service is one that does not say. */ canRelease: boolean | null; /** It comes back by itself. */ recovers?: true; /** Which pause of the model: left out by a service that does not say. */ pausedFor?: "quota" | "login" } | null; /** The reason could not be read now. */ unread?: true; /** The one signed in stopped it: what they say next sets it going. */ onWords?: true;
    /** The model and how hard it thinks, `effort` null when never set. Missing from a service that does not say, or a copy from before it was read. */ profile?: { model: string | null; effort: string | null } };
  /** Whether words can go into the running Turn, asked while the Session is busy. `id` is the Session's id. Null: not known. */
  interjectable: { can: boolean | null };
  /** Whether words said now would begin a Turn. `id` is the Session's id. False also where the model is paused though nothing holds the Session itself. Null: not known. */
  startable: { can: boolean | null };
  /** The questions its Turns asked and what was answered, newest 20. `id` is the Session's id. */
  inputs: NativeInputView[];
  /** What this identity may do that a page shows a button for. */
  me: { mayRelease: boolean; mayMessage: boolean;
    /** Who is signed in, as `consumer` and `liveUse.plan.by` write it. Missing in a copy from before it was read. */
    actorId?: string;
    /** What the service takes it for. Null: it does not say. */
    identityKind?: "human" | "agent" | null;
    /**
     * Whether it may record what it saw of a Delivery at all. Whether of this one is for the Task to say: its `consumer` is this `actorId`, and with
     * `human_required` a human. Null, or missing in an older copy: not known, so there is no button.
     */
    mayAccept?: boolean | null; mayClose?: boolean };
  /** A seat, its newest stretches, and the words for it that are not in a Session yet or not confirmed. `id` is the seat's. */
  seat: { detail: SeatDetail; held: SeatMessage[]; unconfirmed: SeatMessage[] };
  /** Written for the project by the service's owner; null when none is. */
  zone: { timeZone: string | null };
  /** Whether this identity may open sessions of its own here, and from what. A service from before them has no such path: `HTTP_404`. */
  ownOptions: OwnSessionOptions;
  /** One's own sessions, the most recently used first. */
  ownSessions: OwnSession[];
}
export type ResourceName = keyof ResourceTypes;

/** Read by itself, without an id. */
export const listNames = ["decisions", "team", "tasks", "documents", "docShelf", "routines", "schedules", "goals", "stages", "milestones", "goalMap", "openWork", "closings", "teamDay", "health", "subscriptions", "me", "zone", "ownOptions", "ownSessions", "roleSettings", "roleSkills", "teamFile"] as const satisfies readonly ResourceName[];
/** Read for one object. */
export const objectNames = ["task", "taskAssignment", "taskAssignmentHistory", "taskLine", "taskPullRequests", "taskRevisions", "taskHandoffs", "taskWork", "taskFollowUp", "taskTold", "document", "occurrences", "goal", "role", "roleTrials", "roleStanding", "discussion", "session", "recovery", "inputs", "seat", "interjectable", "startable", "messageWords"] as const satisfies readonly ResourceName[];
export type ListName = (typeof listNames)[number];
export type ObjectName = (typeof objectNames)[number];

export const resourceRef = z.union([
  z.strictObject({ name: z.enum(listNames) }),
  z.strictObject({ name: z.enum(objectNames), id: z.uuid() }),
]);
export type ResourceRef = z.infer<typeof resourceRef>;
/** The key a resource is stored under: its id, or "" for a list. */
export const refKey = (ref: ResourceRef): string => "id" in ref ? ref.id.toLowerCase() : "";
