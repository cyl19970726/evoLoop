/**
 * Whether an answer is at least put together as the contract says: the containers the pages go through. One that is not is treated as not read,
 * so that a service and a client that disagree never take the window down. Only what every service has had since it had the path is asked for.
 */
import type { ResourceName } from "../shared/resources";
import type { SceneRead } from "../shared/scene";
import { docTabs } from "../shared/docs";

type Check = (body: unknown) => boolean;
const object: Check = body => typeof body === "object" && body !== null && !Array.isArray(body);
const at = (body: unknown, key: string): unknown => object(body) ? (body as Record<string, unknown>)[key] : undefined;
const lists = (...keys: string[]): Check => body => keys.every(key => Array.isArray(at(body, key)));
const holds = (key: string): Check => body => object(at(body, key));
const list: Check = body => Array.isArray(body);

/** One of one's own sessions: what a page finds it and talks to it by. */
export const sessionFits: Check = body => ["id", "seatId", "sessionId"].every(key => typeof at(body, key) === "string");
export const checkLogFits: Check = lists("lines");
const reviewFits: Check = body => body === null || typeof at(body, "id") === "string" && object(at(body, "by")) && lists("findings", "untried")(body);
export const reviewsFit: Check = body => lists("reviewers")(body) && reviewFits(at(body, "review")) && reviewFits(at(body, "before"));
/** One that is asked for by name is there. */
export const reviewRoundFits: Check = body => body !== null && reviewFits(body);
export const reviewStepsFit: Check = body => typeof at(body, "cursor") === "string" && Array.isArray(at(body, "steps"))
  && (at(body, "steps") as unknown[]).every(step => typeof at(step, "n") === "number" && (at(step, "kind") !== "entry" || typeof at(at(step, "entry"), "id") === "string"));
export const reviewStepFits: Check = body => typeof at(at(body, "entry"), "id") === "string";
/** What the dialog before ending goes through. */
export const endingFits: Check = body => lists("services", "terminals")(body)
  && (at(body, "unsent") === undefined || Array.isArray(at(body, "unsent"))) && (at(body, "ignored") === undefined || Array.isArray(at(at(body, "ignored"), "names")))
  && ["undefined", "number"].includes(typeof at(body, "moreRepositories"))
  && ["unread", "ignored.partial", "repositories", "submoduleCommits"].every(path => { const value = path.split(".").reduce(at, body); return value === undefined || Array.isArray(value); });
export const terminalFits: Check = body => typeof at(body, "id") === "string" && typeof at(body, "state") === "string";
export const terminalsFit: Check = body => typeof at(body, "allowed") === "boolean" && Array.isArray(at(body, "items")) && (at(body, "items") as unknown[]).every(terminalFits);
export const runningFits: Check = body => Array.isArray(at(body, "items")) && (at(body, "items") as unknown[]).every(item => typeof at(item, "pid") === "number" && typeof at(item, "name") === "string");
export const branchesFit: Check = body => Array.isArray(body) && body.every(item => typeof at(item, "name") === "string");

const resources: Record<ResourceName, Check> = {
  routines: lists("items"), schedules: list, occurrences: list,
  docShelf: body => Array.isArray(at(body, "more")) && docTabs.every(([tab]) => Array.isArray(at(at(body, "tabs"), tab))),
  decisions: lists("items"), team: lists("members"), tasks: lists("items"), documents: lists("items"), goals: lists("items"), taskHandoffs: lists("items"), roleTrials: body => lists("items")(body) && (at(body, "items") as unknown[]).every(item => Array.isArray(at(item, "results"))),
  task: holds("task"), document: holds("document"), stages: list, taskRevisions: list, inputs: list, milestones: lists("stages"), goalMap: lists("goals", "stages", "tasks"),
  seat: body => Array.isArray(at(at(body, "detail"), "segments")) && lists("held", "unconfirmed")(body),
  ownOptions: body => typeof at(body, "allowed") === "boolean" && lists("repositories", "models")(body),
  ownSessions: body => Array.isArray(body) && body.every(sessionFits),
  roleSkills: lists("items"), roleSettings: lists("items"), roleStanding: lists("lacks"), teamFile: body => lists("members", "squads")(body) && at(body, "lines") !== undefined && at(body, "leadersHear") !== undefined, messageWords: body => typeof at(body, "words") === "string",
  goal: object, role: object, discussion: object, session: object, taskPullRequests: lists("items"), taskWork: object,
  taskFollowUp: body => at(body, "followUp") === null || typeof at(at(body, "followUp"), "actionTaken") === "string", taskTold: lists("told"),
  teamDay: body => lists("turns")(body) && object(at(body, "owners")) && object(at(body, "after")),
  // Put together by this client from what it read. One before this one kept them without the steps and without what came in.
  openWork: body => lists("tasks")(body) && (at(body, "tasks") as unknown[]).every(item => object(at(item, "at"))), closings: body => lists("tasks")(body) && typeof at(body, "came") === "number",
  taskAssignment: object, taskAssignmentHistory: lists("items"), taskLine: object, me: object, zone: object, recovery: object, interjectable: object, startable: object, health: object, subscriptions: lists("providers", "answeredBy"),
};
const scenes: Record<SceneRead["name"], Check> = {
  changes: lists("files"), tree: lists("items"), processes: lists("commands", "services"), file: body => typeof at(body, "kind") === "string",
};

export const resourceFits = (name: ResourceName, body: unknown): boolean => resources[name](body);
export const sceneFits = (name: SceneRead["name"], body: unknown): boolean => scenes[name](body);
