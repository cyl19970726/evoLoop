import { hasDecisionAuthority, hasPermission, type Goal, type Page, type Principal } from "@evoloop/contracts";
import type { CapabilityView } from "@evoloop/contracts/capabilities";
import type { StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { RuntimeRunRecord } from "@evoloop/contracts/runtime";
import type { SessionMessageProcessing, SessionMessageRecord } from "@evoloop/contracts/session-messages";
import type { NativeInputView } from "@evoloop/contracts/session-observation";
import type { SessionExecutionProfile, SessionRecoveryGate, SessionRecoveryView } from "@evoloop/contracts/session-recovery";
import type { SessionLineEntry } from "@evoloop/contracts/session-line";
import type { DirectInputCapability } from "@evoloop/contracts/direct-input";
import { firstLine } from "../shared/heard";
import type { ResourceName, ResourceRef, ResourceTypes } from "../shared/resources";
import { projectPath, ServiceError, type Api } from "./api";
import { readTeam, teamRule } from "./team";
import { readTeamFile } from "./team-file";
import type { TeamView } from "../shared/team";
import type { TeamDay } from "../shared/team-day";
import { openWorkRule, readClosings, readOpenWork, readZone } from "./today";
import { readHealth } from "./health";
import { readSubscriptions } from "./subscriptions";
import { readShelf } from "./docs";
import { readTeamDay } from "./team-day";
import { readTold } from "./told";
import { computerZone } from "../shared/day";

interface Source {
  /** `before`: the copy on this computer, for the one reading that builds on it. */
  read(api: Api, projectId: string, id: string, before?: unknown): Promise<unknown>;
  /** The object's version inside the answer, so an event about a version already here is not read twice. Absent: every event makes it stale. */
  version?(body: never): number | null;
  /** A part of it could not be read just now: it is read again, though nothing changes meanwhile. */
  partial?(body: never): boolean;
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
/** What is overdue, and which stage a goal stands at, go by the day of the project's zone. */
const inZone = (path: string): Source["read"] => async (api, projectId) => {
  const zone = await readZone(api, projectId) ?? computerZone();
  return api.read(projectPath(projectId, `${path}?timeZone=${encodeURIComponent(zone)}`));
};
const readSeat: Source["read"] = async (api, projectId, id) => {
  const at = <T>(rest: string) => api.read<T>(projectPath(projectId, `/seats/${id}${rest}`));
  const [detail, held, unconfirmed] = await Promise.all([at("?limit=20"), at("/messages?state=held"), at("/messages?state=unconfirmed")]);
  return { detail, held, unconfirmed };
};
/** The answers to words said straight in that mean the Session is held, with the service's sentence about it. */
const holds = new Set(["PROVIDER_HELD", "RECOVERY_BLOCKED", "RECOVERY_IN_PROGRESS"]);
const readRecovery: Source["read"] = async (api, projectId, id) => {
  const view = await api.read<SessionRecoveryView>(projectPath(projectId, `/runtime/sessions/${id}/recovery`));
  const hold = view.gate && view.gate.phase !== "open" ? await readHold(api, projectPath(projectId, `/sessions/${id}/direct-input-capability`)) : null;
  const profile = profileOf(view.executionProfile);
  const cause = view.gate?.phase === "blocked" ? await readCause(api, projectId, view.gate) : undefined;
  return { gate: view.gate, hold: hold ?? null, ...cause && { causeTaskId: cause.taskId, halted: cause.halted }, ...hold === undefined ? { unread: true as const } : {}, ...view.resumesOnYourWords ? { onWords: true as const } : {},
    ...view.mayInterrupt === false ? { mayInterrupt: false as const } : {}, ...profile ? { profile } : {} };
};
/**
 * The model and how hard it thinks, both of one revision: the one the engine last confirmed, where the service says which that is, else the one
 * the Session is set to. A null effort was never set. Undefined: the service does not say.
 */
export function profileOf(profile: SessionExecutionProfile | null | undefined): ResourceTypes["recovery"]["profile"] {
  if (!profile?.revision) return undefined;
  const on = !!profile.activeRevisionId && profile.activeModel !== undefined;
  return { model: (on ? profile.activeModel : profile.revision.model) ?? null, effort: (on ? profile.activeReasoningEffort : profile.revision.reasoningEffort) ?? null };
}
/** The answers that say words cannot go into the running Turn, whatever engine it is. */
const cannotJoin = new Set(["NATIVE_STEER_UNAVAILABLE", "DIRECT_STEER_DISABLED", "DIRECT_GRANT_MISSING", "TURN_STOPPING"]);
/** Null: this answer says neither, as when the input is busy for a moment. */
export const canInterject = (able: DirectInputCapability): boolean | null =>
  able.available && able.mode === "steer" ? true : cannotJoin.has(able.reasonCode) ? false : null;
/**
 * When to ask again, after an answer that says neither. A Turn just beginning is answered as busy until the service has its ID, and nothing is
 * announced when it has it (a message's Turn going from dispatching to running), so the last try comes some seconds later.
 */
const askAgain = [300, 300, 1000, 2000, 4000];
/** Busy for a moment, not up yet, or the engine's Thread was not read. After a change of model the service answers `NATIVE_ADMISSION_MISSING` once, and the next time that it can. */
const notYet = new Set(["SESSION_INPUT_BUSY", "SESSION_BUSY", "NATIVE_UNAVAILABLE", "NATIVE_ADMISSION_MISSING", "NATIVE_ADMISSION_UNKNOWN"]);
/** Null: this answer says neither. Any other than that it would begin one is a no. */
const canStart = (able: DirectInputCapability): boolean | null => able.available && able.mode === "start" ? true : notYet.has(able.reasonCode) ? null : false;
/** An answer that says neither is asked for a few more times, and no more until something happens: then it is `otherwise`. */
const readAble = (says: (able: DirectInputCapability) => boolean | null, otherwise: (before: unknown) => { can: boolean | null }): Source["read"] => async (api, projectId, id, before) => {
  const path = projectPath(projectId, `/sessions/${id}/direct-input-capability`);
  for (let tries = 1; ; tries += 1) {
    const able = await api.read<DirectInputCapability>(path).catch(error => { if (error instanceof ServiceError && error.status === 401) throw error; return null; });
    const can = able ? says(able) : null;
    if (can !== null) return { can };
    const wait = askAgain[tries - 1];
    if (wait === undefined) return otherwise(before);
    await new Promise(done => setTimeout(done, wait));
  }
};
/**
 * Whose Run it stopped in, or what the words were about; and whether somebody asked for it to be stopped, which the gate does not tell: a message that
 * was stopped only `failed`, and a Run whose engine went is `interrupted`. Undefined, not read, is no failure, and is asked for again.
 */
async function readCause(api: Api, projectId: string, { causeKind, causeId }: SessionRecoveryGate): Promise<{ taskId: string | null; halted: boolean } | undefined> {
  if (!causeId || causeKind !== "run" && causeKind !== "message") return { taskId: null, halted: false };
  try {
    if (causeKind === "run") {
      const run = await api.read<Pick<RuntimeRunRecord, "taskId" | "interruptRequested" | "stopRequestedAt">>(projectPath(projectId, `/runtime/runs/${causeId}`));
      return { taskId: run.taskId, halted: run.interruptRequested || !!run.stopRequestedAt };
    }
    const { message, processing } = await api.read<{ message: Pick<SessionMessageRecord, "context">; processing: Pick<SessionMessageProcessing, "interruptOperationId"> | null }>(projectPath(projectId, `/session-messages/${causeId}`));
    return { taskId: message.context?.taskId ?? null, halted: !!processing?.interruptOperationId };
  } catch { return undefined; }
}
/** What a newer service says beside the reason: that it comes back by itself, and which pause of the model it is. An older one says neither. */
const said = (able: DirectInputCapability & { recovers?: unknown; pausedFor?: unknown }) => {
  const pausedFor = able.pausedFor === "quota" ? "quota" as const : able.pausedFor === "login" ? "login" as const : undefined;
  return { ...able.recovers === true && { recovers: true as const }, ...pausedFor && { pausedFor } };
};
/** Without it the stop is still shown, but with no words and no button. Undefined: it could not be read now. */
async function readHold(api: Api, path: string): Promise<NonNullable<ResourceTypes["recovery"]["hold"]> | null | undefined> {
  for (let tries = 1; ; tries += 1) {
    const able = await api.read<DirectInputCapability>(path).catch(error => { if (error instanceof ServiceError && error.status === 401) throw error; return null; });
    // `canRelease` comes with any reason that is about a stopped Session, whatever its code.
    if (able && (able.canRelease !== undefined || holds.has(able.reasonCode))) return { code: able.reasonCode, reason: able.detail ?? null, canRelease: able.canRelease ?? null, ...said(able) };
    // For the moment the service tries to deliver what waits, it answers that the input is busy instead of why it is held.
    // Not up yet, the runtime cannot say: asked again, like an answer that did not come.
    if (able?.reasonCode !== "SESSION_INPUT_BUSY") return able && able.reasonCode !== "NATIVE_UNAVAILABLE" ? null : undefined;
    if (tries === 5) return undefined;
    await new Promise(done => setTimeout(done, 200));
  }
}
const readMe: Source["read"] = async (api, projectId) => {
  const { principal } = await api.read<{ principal: Principal }>("/api/session");
  // The service refuses a runtime worker whatever it was granted.
  return { mayRelease: hasDecisionAuthority(principal, projectId, "session") && !principal.actorId.startsWith("worker-"),
    mayMessage: hasPermission(principal, projectId, "session"), mayClose: hasDecisionAuthority(principal, projectId, "task"),
    actorId: principal.actorId, identityKind: principal.identityKind ?? null,
    // The service asks for the permission first, then who it is: the second is not known when it does not say.
    mayAccept: hasPermission(principal, projectId, "task") ? principal.identityKind ? true : null : false };
};

/** Where each name is read from. The only list of read paths. */
export const sources: Record<ResourceName, Source> = {
  decisions: { read: from(() => "/decisions-for-me") },
  team: { read: (api, projectId, _id, before) => readTeam(api, projectId, before as TeamView | null | undefined ?? null), version: () => teamRule },
  tasks: { read: from(() => "/tasks?limit=100") },
  // Deliveries, reviews and assignments of a Task are reported as `task` without raising its version: always read again.
  task: { read: from(id => `/tasks/${id}`) },
  taskAssignment: { read: async (api, projectId, id) => ({ assignment: await api.read(projectPath(projectId, `/tasks/${id}/assignment`)) }) },
  taskAssignmentHistory: { read: from(id => `/tasks/${id}/assignment/history?limit=50`) },
  taskLine: { read: async (api, projectId, id) => ({ entry: (await api.read<{ lines: Array<{ entries: SessionLineEntry[] }> }>(projectPath(projectId, "/session-lines")))
    .lines.flatMap(line => line.entries).find(entry => entry.taskId === id && ["queued", "suspended", "starting"].includes(entry.state)) ?? null }) },
  // One the service did not get to read is asked again, as much as one not answered.
  taskPullRequests: { read: from(id => `/tasks/${id}/pull-requests`), partial: (body: ResourceTypes["taskPullRequests"]) => body.items.some(item => item.stale) },
  taskRevisions: { read: from(id => `/tasks/${id}/revisions`) },
  taskHandoffs: { read: from(id => `/tasks/${id}/handoffs?limit=100`) },
  documents: { read: from(() => "/documents?limit=100") },
  docShelf: { read: (api, projectId, _id, before) => readShelf(api, projectId, before as ResourceTypes["docShelf"] | undefined), partial: (body: ResourceTypes["docShelf"]) => body.manualUnread === true },
  routines: { read: from(() => "/routine-health") },
  schedules: { read: from(() => "/schedules") },
  occurrences: { read: from(id => `/schedules/${id}/occurrences`) },
  taskWork: { read: from(id => `/work-management/tasks/${id}`) },
  taskFollowUp: { read: from(id => `/tasks/${id}/attention`) },
  taskTold: { read: readTold },
  document: { read: from(id => `/documents/${id}`), version: (body: { document: { version: number } }) => body.document.version },
  goals: { read: readGoals },
  goal: { read: from(id => `/goals/${id}`), version: (body: { version: number }) => body.version },
  stages: { read: from(() => "/stages") },
  milestones: { read: inZone("/stages/milestones") },
  // A service from before it has no such path: `HTTP_404`.
  goalMap: { read: inZone("/goal-map") },
  openWork: { read: readOpenWork, version: () => openWorkRule },
  closings: { read: async (api, projectId) => readClosings(api, projectId, await readZone(api, projectId)) },
  teamDay: { read: async (api, projectId, _id, before) => readTeamDay(api, projectId, await readZone(api, projectId), before as TeamDay | null | undefined ?? null), partial: (body: TeamDay) => !body.whole || !Array.isArray(body.said) },
  teamFile: { read: readTeamFile },
  messageWords: { read: async (api, projectId, id) => ({ words: firstLine((await api.read<{ message: Pick<SessionMessageRecord, "content"> }>(projectPath(projectId, `/session-messages/${id}`))).message.content) }) },
  health: { read: api => readHealth(api) },
  subscriptions: { read: (api, projectId) => readSubscriptions(api, projectId) },
  me: { read: readMe },
  seat: { read: readSeat },
  zone: { read: async (api, projectId) => ({ timeZone: await readZone(api, projectId) }) },
  ownOptions: { read: from(() => "/own-sessions/options") },
  // Nothing says when one has been made ready, or ended: while one is on the way, the list is read again.
  ownSessions: { read: from(() => "/own-sessions"), partial: (body: ResourceTypes["ownSessions"]) => body.some(item => item.state === "preparing" || item.state === "ending") },
  recovery: { read: readRecovery, partial: (body: ResourceTypes["recovery"]) => body.unread === true || body.gate?.phase === "blocked" && (body.causeTaskId === undefined || body.halted === undefined) },
  // Asked while it is busy: what was known stays.
  interjectable: { read: readAble(canInterject, before => before as ResourceTypes["interjectable"] | undefined ?? { can: null }) },
  startable: { read: readAble(canStart, () => ({ can: null })), partial: (body: ResourceTypes["startable"]) => body.can === null },
  inputs: { read: async (api, projectId, id) => (await api.read<{ items: NativeInputView[] }>(projectPath(projectId, `/runtime/sessions/${id}/inputs`))).items },
  role: { read: from(id => `/roles/${id}`), version: (body: { version: number }) => body.version },
  roleTrials: { read: from(id => `/capability-trials?roleId=${id}&limit=100`) },
  roleStanding: { read: async (api, projectId, id): Promise<ResourceTypes["roleStanding"]> => {
    const { target, items } = await api.read<Pick<CapabilityView, "target" | "items">>(projectPath(projectId, `/capability-check?roleId=${id}`));
    // One that is being tried again still holds as it came out the last time: until that is over the service gives out no work by it.
    return { provider: target.provider, model: target.model, lacks: items.flatMap(({ capability, state, result }) => state === "lacks" || state === "trying" && result?.outcome === "lacks" ? [{ capability, until: result?.countsUntil ?? null }] : []) };
  } },
  roleSkills: { read: from(() => "/role-skills") },
  roleSettings: { read: from(() => "/role-settings") },
  discussion: { read: from(id => `/discussions/${id}`) },
  session: { read: from(id => `/session-work/${encodeURIComponent(`owned:${id}`)}`) },
};

export interface Affected { ref: ResourceRef; /** Null: stale whatever is stored. */ version: number | null }

/** What one stored event makes stale (the table in docs/architecture/project-events.md, section 3). */
export function affectedBy(event: StoredProjectEvent): Affected[] {
  // What becomes of words said to a seat is reported as something of its Session's, naming the seat.
  const seat = event.kind === "object.changed" && event.seatId && event.objectType !== "seat" ? [{ ref: { name: "seat" as const, id: event.seatId }, version: null }] : [];
  // One's own sessions are seats: whether one of them runs, or waits for an answer, is in their list.
  // A Task's change is in there too (below, with the rest of what it makes stale).
  const task = event.kind === "object.changed" && event.objectType === "task";
  const own = !task && (event.seatId || event.kind === "object.changed" && event.objectType === "seat") ? [{ ref: { name: "ownSessions" as const }, version: null }] : [];
  return [...seat, ...own, ...affectedByObject(event)];
}
function affectedByObject(event: StoredProjectEvent): Affected[] {
  const stale = (...refs: ResourceRef[]): Affected[] => refs.map(ref => ({ ref, version: null }));
  // A stop, a release and an answer are each reported only as something of the Session's.
  const session = (id: string | null) => id ? stale({ name: "session", id }, { name: "recovery", id }, { name: "inputs", id }, { name: "interjectable", id }, { name: "startable", id }) : [];
  if (event.kind === "decision.changed") return [...stale({ name: "decisions" }, { name: "goalMap" }), ...session(event.sessionId)];
  if (event.kind === "session.state") return [...session(event.sessionId), ...stale({ name: "teamDay" })];
  const { objectId: id, revision: version } = event;
  switch (event.objectType) {
    // A Task's state, phase or place in a stage: each of the three readings of 今天 is made of these. Nothing else makes all three stale.
    // Giving it to a Session, taking it over and delivering it are reported as the Task's too.
    // Where a Task stands and for whom it waits also changes with a decision, a stage, and the name of a role.
    // And where the pull request of one's own session has got to goes by its Task: the service works it out as that list is read.
    case "task": return stale({ name: "task", id }, { name: "taskAssignment", id }, { name: "taskAssignmentHistory", id }, { name: "taskLine", id }, { name: "taskPullRequests", id }, { name: "taskRevisions", id }, { name: "taskHandoffs", id }, { name: "taskWork", id }, { name: "taskFollowUp", id }, { name: "tasks" }, { name: "openWork" }, { name: "closings" }, { name: "milestones" }, { name: "goalMap" }, { name: "ownSessions" });
    case "document": return [{ ref: { name: "document", id }, version }, ...stale({ name: "documents" }, { name: "docShelf" })];
    case "goal": return [{ ref: { name: "goal", id }, version }, ...stale({ name: "goals" }, { name: "goalMap" })];
    case "stage": return stale({ name: "stages" }, { name: "milestones" }, { name: "decisions" }, { name: "goalMap" });
    // A trial is asked for, begins and ends without a version of the role's own.
    case "role": return [{ ref: { name: "role", id }, version }, ...stale({ name: "roleTrials", id }, { name: "roleStanding", id }, { name: "roleSkills" }, { name: "roleSettings" }, { name: "team" }, { name: "decisions" }, { name: "goalMap" })];
    case "discussion": return stale({ name: "discussion", id }, { name: "decisions" }, { name: "goalMap" });
    case "seat": return stale({ name: "seat", id }, { name: "team" }, { name: "teamFile" });
    case "session": return [...session(id), ...stale({ name: "team" })];
    // When a Turn begins and when it ends: nothing else is heard of it.
    case "message": case "direct_input": case "run": return [...session(event.sessionId), ...stale({ name: "teamDay" })];
    default: return [];
  }
}
