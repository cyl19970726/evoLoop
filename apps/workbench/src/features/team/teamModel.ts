// 团队 (`/team`, the canvas boards Team, TeamScale and ShellTeam of 2026-12-11): what the page says, kept apart from rendering so each rule can be
// checked without a browser. One page answers who does what, who is free, who has stopped, what changed in the division of work this week and how
// much was used. Every figure here is a reading of an existing read (the agent directory, the open Tasks, the usage ledger, the duties, the decisions
// for the owner, the duties' revisions and bindings); a part that was not read is null and the page says so, never 0.
import type { DecisionItem } from "@evoloop/contracts/decision-requests";
import type { RoleRecord, RoleRevision, RoleSessionBinding } from "@evoloop/contracts/roles";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import type { UsageOverview } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Tone } from "@evoloop/ui";
import { takesWork } from "../../shared/duties";
import { readerName } from "../../shared/readerNames";
import type { ArrangementRow } from "../sessions";

const minute = 60_000, hour = 60 * minute, day = 24 * hour;

/** The four states a person of the team is drawn in: the dot at the avatar, the word under the name. `unknown` is never drawn as free. */
export type PersonState = "doing" | "idle" | "stopped" | "waiting" | "unknown";
export type StatusKind = "held" | "waiting" | "unusable" | "unread" | "lifecycle" | "unverified" | "working" | "replying" | "idle";

export function personState(kind: StatusKind): PersonState {
  if (kind === "working" || kind === "replying") return "doing";
  if (kind === "idle") return "idle";
  if (kind === "held" || kind === "unusable" || kind === "lifecycle") return "stopped";
  if (kind === "waiting") return "waiting";
  return "unknown";
}
export const personStateWord: Record<PersonState, string> = { doing: "正在做", idle: "闲着", stopped: "停住了", waiting: "等你回话", unknown: "状态待核对" };
export const personStateTone: Record<PersonState, "running" | "idle" | "blocked" | "waiting"> = { doing: "running", idle: "idle", stopped: "blocked", waiting: "waiting", unknown: "idle" };

/** A span as the page says it: 12 分钟, 5 小时, 3 天 9 小时. Under a minute is 刚才. */
export function spanText(ms: number): string {
  if (!Number.isFinite(ms) || ms < minute) return "不到 1 分钟";
  const days = Math.floor(ms / day), hours = Math.floor(ms % day / hour), minutes = Math.floor(ms % hour / minute);
  if (days) return hours ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours) return `${hours} 小时`;
  return `${minutes} 分钟`;
}

/** An amount of use, in 万 under one 亿 and in 亿 above: 9139 万, 28.9 亿, 0.9 亿. Never the unit's own name. */
export function amountText(units: number): string {
  if (units >= 1e8) return `${(units / 1e8).toFixed(units >= 1e11 ? 0 : 1)} 亿`;
  const wan = units / 1e4;
  return `${wan >= 100 ? Math.round(wan) : Number(wan.toFixed(wan >= 10 ? 0 : 1))} 万`;
}

/** A column label in 亿 with two significant figures: 9.9, 0.91, 0.15. */
export function yiFigure(units: number): string {
  const yi = units / 1e8;
  if (yi >= 10) return String(Math.round(yi));
  return yi >= 0.001 ? yi.toPrecision(2) : "0";
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayStart = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** 今天 09:14, 昨天 20:09, 12-08 19:42: when something last happened, in the reader's own day. */
export function clockText(iso: string | null | undefined, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "没有记录";
  const d = new Date(at), time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const ago = Math.round((dayStart(now) - dayStart(at)) / day);
  return ago === 0 ? `今天 ${time}` : ago === 1 ? `昨天 ${time}` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}
/** When something last moved, as the person's row says it: 今天 09:14, or 今天 / 12-10 alone when only the ledger's day is known. */
export function movedText(moved: Person["moved"], now: number): string {
  if (!moved) return "没有记录";
  if (!moved.day) return clockText(new Date(moved.at).toISOString(), now);
  const ago = Math.round((Date.parse(`${localKey(now)}T00:00:00Z`) - Date.parse(`${moved.day}T00:00:00Z`)) / day);
  return ago <= 0 ? "今天" : ago === 1 ? "昨天" : moved.day.slice(5);
}

/** The end of each owned session's last ledger day with any use, as an instant: the ledger counts days in its own time zone. */
export function usedUntil(usage: UsageOverview): Map<string, { end: number; day: string }> {
  const result = new Map<string, { end: number; day: string }>();
  for (const session of usage.sessions) {
    const last = session.days.filter(entry => entry.inputTokens > 0).map(entry => entry.day).sort().at(-1);
    if (last) result.set(session.sessionId, { end: zonedMidnight(last, usage.timeZone) + day, day: last });
  }
  return result;
}

/** The instant a `YYYY-MM-DD` day begins in a time zone. */
export function zonedMidnight(key: string, timeZone: string): number {
  const utc = Date.parse(`${key}T00:00:00Z`);
  return utc - zoneOffsetMinutes(timeZone, utc) * minute;
}
const localKey = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
function zoneOffsetMinutes(timeZone: string, instant: number): number {
  const at = instant - instant % minute;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(at));
    const get = (type: string) => Number(parts.find(part => part.type === type)?.value);
    return Math.round((Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute")) - at) / minute);
  } catch { return 0; }
}

export const monthDay = (iso: string) => { const d = new Date(iso); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// ------------------------------------------------------------------------------------------------ tasks

/** Whose hands a task is in, in the eight words of the design (卡在谁手里). */
export type TaskWord = "you" | "none" | "take" | "doing" | "acceptance" | "back" | "stopped" | "done";
export const taskWordText: Record<TaskWord, string> = { you: "等你", none: "没人接", take: "等接手", doing: "正在做", acceptance: "等验收", back: "被打回", stopped: "任务受阻", done: "做完了" };
export const taskWordTone: Record<TaskWord, Tone> = { you: "waiting", none: "idle", take: "violet", doing: "running", acceptance: "sky", back: "waiting", stopped: "blocked", done: "idle" };

export function taskWord(task: Pick<LeaderWorkTask, "phase" | "taskState" | "responsible" | "sessionLine">, askedOfYou = false): TaskWord {
  if (task.taskState === "done" || task.taskState === "cancelled") return "done";
  if (askedOfYou || task.responsible.kind === "user") return "you";
  switch (task.phase) {
    case "rework": return "back";
    case "running": case "awaiting_delivery": return "doing";
    case "awaiting_acceptance": return "acceptance";
    case "awaiting_assignment": return "take";
    case "unassigned": return task.sessionLine ? "take" : "none";
    case "blocked": return "stopped";
    default: return "take";
  }
}

/** How long the task has been where it is now, from the task's own timing; null when the record has none. */
export const waitedMs = (task: Pick<LeaderWorkTask, "timing">): number | null => task.timing?.current?.elapsedMs ?? null;

/**
 * The quiet words after a task's title: how long it has waited where it is, and for 等你 what it waits for. `unheld` is a task nobody holds (a return
 * nobody took back says so); `laterAt` is a next look agreed for a later day, which the words end with.
 */
export function taskTail(task: HeldTask, word: TaskWord, more: { unheld?: boolean; laterAt?: string | null | undefined; now?: number } = {}): string {
  const waited = waitedMs(task);
  const span = waited === null ? null : spanText(waited);
  const said = word === "you" ? span ? `等你定，已等 ${span}` : "等你定"
    : word === "back" ? more.unheld ? span ? `被打回后还没人接，已等 ${span}` : "被打回后还没人接" : span ? `已搁 ${span}` : "被打回"
    : word === "acceptance" ? span ? `交了，已等 ${span}` : "交了，等验收"
    : word === "doing" ? span ? `已做 ${span}` : ""
    : span ? `已等 ${span}` : "";
  const later = more.laterAt ? `约好 ${clockText(more.laterAt, more.now ?? Date.now())} 再看` : "";
  const place = task.place === undefined ? "" : task.place === null ? "在排队" : `排第 ${task.place}`;
  return [place, task.held ? "暂停中" : "", said, later].filter(Boolean).join("，");
}

/** A task as one agent holds it. `place` is set when it waits in that agent's line: its rank there, or null when the line gives none. */
export type HeldTask = LeaderWorkTask & { place?: number | null; held?: boolean };

/** What one agent holds: running, assigned, and what waits in its line (arrangementModel keeps those apart). */
export function heldTasks(row: Pick<ArrangementRow, "running" | "assigned" | "queued">, read: ReadonlyMap<string, LeaderWorkTask>): HeldTask[] {
  return [...row.running, ...row.assigned, ...row.queued.flatMap(entry => {
    const task = read.get(entry.taskId);
    return task ? [{ ...task, place: entry.position, ...(entry.held ? { held: true } : {}) }] : [];
  })];
}

/** Why having no task listed does not mean having none, or null when it does: the tasks were not read whole, or this agent's line was not read. */
export function unreadHolding(read: { tasksComplete: boolean; queuesRead: boolean }, row: Pick<ArrangementRow, "queued"> | undefined,
  known: ReadonlyMap<string, LeaderWorkTask>): string | null {
  if (!read.tasksComplete) return "任务没读全，说不准手上有什么。";
  return !read.queuesRead || row?.queued.some(entry => !known.has(entry.taskId)) ? "排队的任务没读到，说不准手上有什么。" : null;
}

/** How many have something in hand, or null when what was read cannot say: then no number is written. */
export function holdingCount(people: readonly Pick<Person, "tasks" | "unread">[], tasksRead: boolean): number | null {
  return tasksRead && people.every(person => person.tasks.length || !person.unread) ? people.filter(person => person.tasks.length).length : null;
}

const openTask = (task: LeaderWorkTask) => task.taskState === "todo" || task.taskState === "in_progress";

// ------------------------------------------------------------------------------------------------ people and duties

export interface Person {
  key: string;
  session: ObservedSession;
  name: string;
  state: PersonState;
  /** Free, and nothing recorded for `idleMs`: neither a run's progress nor any use in the ledger. */
  idleMs: number | null;
  /** The latest sign it moved: a run's progress, or the end of the last ledger day it used anything (the ledger keeps days, not times). */
  moved: { at: number; day: string | null } | null;
  tasks: HeldTask[];
  unread?: string | null;
  usedToday: number | null;
  flagged: boolean;
}

export interface DutyGroup {
  /** The duty's id, or null for the agents whose duty this read does not know. */
  id: string | null;
  name: string;
  layer: "business" | "system";
  role: RoleRecord | null;
  people: Person[];
  /** Open tasks of this duty nobody holds. */
  unheld: LeaderWorkTask[];
  usedToday: number | null;
  flagged: boolean;
}

/** One day without progress is when a free agent is worth a look (人多了 · 出了状况的). */
export const idleFlagMs = day;

export interface PeopleInput {
  sessions: readonly ObservedSession[];
  /** The agent's state, judged once (useAgentStatusOf). */
  kindOf(session: ObservedSession): StatusKind;
  /** The agent's open tasks (arrangementModel's rows: running, assigned and queued). */
  tasksOf(session: ObservedSession): HeldTask[];
  /** Why having no task listed does not mean having none (unreadHolding), or null. */
  unreadOf?(session: ObservedSession): string | null;
  /** Open tasks nobody holds. */
  unassigned: readonly LeaderWorkTask[];
  /** False while the queues are not read: a task no one is assigned to may be waiting in a line, so it puts no duty among those with something wrong. */
  queuesRead?: boolean;
  roles: readonly RoleRecord[] | null;
  usedToday: ReadonlyMap<string, number | null>;
  /** The end of the last ledger day on which the agent used anything, by its owned session id. */
  usedUntil?: ReadonlyMap<string, { end: number; day: string }>;
  isLeader(session: ObservedSession): boolean;
  nameOf(session: ObservedSession): string;
  now: number;
}

const leaderTemplate = (role: RoleRecord | null) => (role?.proposal as { templateKey?: string } | undefined)?.templateKey === "lead";

/**
 * The people grouped by duty: business duties first, then system ones, each in the order the duties were created (统筹 first among the system ones).
 * An agent whose duty the read does not list keeps its own group under its duty's title, so nobody is left out.
 */
export function groupPeople(input: PeopleInput): DutyGroup[] {
  const roles = input.roles ?? [];
  const byId = new Map(roles.map(role => [role.id, role]));
  const groups = new Map<string, DutyGroup>();
  const groupFor = (id: string | null, title: string, system: boolean): DutyGroup => {
    const key = id ?? `title:${title}`;
    let group = groups.get(key);
    if (!group) {
      const role = id ? byId.get(id) ?? null : null;
      group = { id, name: readerName(role?.proposal.title ?? title), layer: (role ? role.proposal.roleClass === "system" : system) ? "system" : "business",
        role, people: [], unheld: [], usedToday: null, flagged: false };
      groups.set(key, group);
    }
    return group;
  };
  // Live duties first, so a duty with nobody on it still has its row (and its unheld tasks).
  for (const role of [...roles].sort((a, b) => a.createdAtUtc.localeCompare(b.createdAtUtc)))
    if (takesWork(role) || role.state === "retirement-pending") groupFor(role.id, role.proposal.title, role.proposal.roleClass === "system");
  // A closed Session is a retired member, not a stopped one: the duty it served keeps its row, but the closed Session is no person of the team
  // (it was read as 停住了, and as the 统筹, after the Leader was swapped and the old Session closed). Only the Sessions that are current count.
  for (const session of input.sessions.filter(session => session.runtimeState !== "closed")) {
    const role = session.roles[0];
    const group = groupFor(role?.id ?? null, role?.title ?? "职责未登记", input.isLeader(session));
    const kind = input.kindOf(session);
    const state = personState(kind);
    const ownedId = session.key.startsWith("owned:") ? session.key.slice(6) : null;
    const progress = session.lastProgressAt ? Date.parse(session.lastProgressAt) : NaN;
    const use = ownedId ? input.usedUntil?.get(ownedId) : undefined;
    const used = use?.end ?? NaN;
    const moved = Number.isFinite(used) && (!Number.isFinite(progress) || used > progress) ? { at: Math.min(used, input.now), day: use!.day }
      : Number.isFinite(progress) ? { at: progress, day: null } : null;
    const idleMs = state === "idle" && moved ? Math.max(0, input.now - moved.at) : null;
    const tasks = input.tasksOf(session);
    const usedToday = ownedId ? input.usedToday.get(ownedId) ?? null : null;
    const flagged = state === "stopped" || idleMs !== null && idleMs > idleFlagMs || tasks.some(task => task.phase === "rework" && (waitedMs(task) ?? 0) > day);
    group.people.push({ key: session.key, session, name: input.nameOf(session), state, idleMs, moved, tasks, usedToday, flagged, unread: input.unreadOf?.(session) ?? null });
  }
  for (const task of input.unassigned) {
    const owner = task.owner ?? null;
    if (!openTask(task) || !owner || !groups.has(owner)) continue;
    groups.get(owner)!.unheld.push(task);
  }
  const all = [...groups.values()].filter(group => group.people.length || group.unheld.length || group.role);
  for (const group of all) {
    const readings = group.people.map(person => person.usedToday).filter((value): value is number => value !== null);
    group.usedToday = readings.length ? readings.reduce((sum, value) => sum + value, 0) : null;
    group.flagged = group.people.some(person => person.flagged) || input.queuesRead !== false && group.unheld.length > 0;
    // 统筹 first among the system duties; inside a duty, people as the directory lists them.
  }
  const rank = (group: DutyGroup) => (group.layer === "business" ? 0 : leaderTemplate(group.role) || group.people.some(person => input.isLeader(person.session)) ? 1 : 2);
  return all.map((group, index) => ({ group, index })).sort((a, b) => rank(a.group) - rank(b.group) || a.index - b.index).map(item => item.group);
}

/** 3 人 · 都闲着 / 4 人 · 3 个正在做，1 个闲着: what a duty's row says about its people. */
export function peopleLine(people: readonly Pick<Person, "state">[]): string {
  if (!people.length) return "还没有人";
  const counts = new Map<PersonState, number>();
  for (const person of people) counts.set(person.state, (counts.get(person.state) ?? 0) + 1);
  const only = counts.size === 1 ? [...counts.keys()][0]! : null;
  const head = `${people.length} 人`;
  if (only) return `${head} · ${people.length === 1 ? personStateWord[only] : only === "idle" ? "都闲着" : only === "doing" ? "都在做" : `都${personStateWord[only]}`}`;
  const order: PersonState[] = ["doing", "stopped", "waiting", "idle", "unknown"];
  return `${head} · ${order.filter(state => counts.has(state)).map(state => `${counts.get(state)} 个${personStateWord[state]}`).join("，")}`;
}

/** Where a duty's trial stands, as its row ends: 试行到 12-10 · 已过 1 天 (late), 试行到 12-18, 正式. */
export function trialText(role: RoleRecord | null, now: number): { text: string; late: boolean } | null {
  if (!role) return null;
  if (role.state === "active") return { text: "正式", late: false };
  if (role.state === "retirement-pending") return { text: "等交接后撤掉", late: false };
  if (role.state !== "trial") return null;
  const review = Date.parse(role.reviewAtUtc);
  if (!Number.isFinite(review)) return { text: "试行中", late: false };
  const days = Math.round((dayStart(now) - dayStart(review)) / day);
  if (days > 0) return { text: `试行到 ${monthDay(role.reviewAtUtc)} · 已过 ${days} 天`, late: true };
  if (days === 0) return { text: "试行到今天 · 该回看了", late: true };
  return { text: `试行到 ${monthDay(role.reviewAtUtc)}`, late: false };
}

/** How many people the team page shows at once: 8 or fewer, every duty open; more, only the duties with something wrong (人多了). */
export const openAllUpTo = 8;

// ------------------------------------------------------------------------------------------------ decisions

const teamWords = /职责|试行|分工|人手|加人|撤掉|转正/u;
/** The owner's decisions that are about the team: a duty proposal, or a request whose question is about duties, trials or staffing. */
export function teamDecisions(items: readonly DecisionItem[]): DecisionItem[] {
  return items.filter(item => item.kind === "role_proposal" || item.kind === "decision_request" && teamWords.test(item.title));
}

/** The first clause of a question, for the tile under 团队的事等你: 五个试行中的职责都已到回看时间. */
export function shortQuestion(title: string): string {
  return title.split(/[，,？?。：:]/u, 1)[0]!.trim() || title;
}

/** A decision request's suggestion, the sentence that starts with 建议, as the agent wrote it; null when there is none. */
export function suggestionOf(item: DecisionItem): string | null {
  if (item.kind !== "decision_request") return null;
  const sentence = (item.detail ?? "").split(/(?<=[。！？])/u).map(part => part.trim()).find(part => part.startsWith("建议"));
  return sentence ?? null;
}

/** The duties a decision names (by their stored or reader's name), in the order the page lists them. */
export function dutiesNamed(item: DecisionItem, groups: readonly DutyGroup[]): DutyGroup[] {
  if (item.kind === "role_proposal") return groups.filter(group => group.id === item.roleId);
  const text = item.title;
  const named = groups.filter(group => text.includes(group.name) || !!group.role && text.includes(group.role.proposal.title));
  if (named.length) return named;
  // 五个试行中的职责: a question about every duty on trial.
  return /(?:所有|全部|[二三四五六七八九十\d]+\s*[个项])(?:试行中的)?职责/u.test(text) ? groups.filter(group => group.role?.state === "trial") : [];
}

// ------------------------------------------------------------------------------------------------ 出了状况的

export type FlagKind = "stopped" | "idle" | "back" | "none" | "stale" | "trial";
export interface Flag {
  kind: FlagKind;
  /** The chip at the row's start. */
  word: string;
  wordTone: "blocked" | "waiting" | "idle";
  /** Who the row is about: one or more people, or duties. */
  people: Person[];
  duties: DutyGroup[];
  who: string;
  /** What happened and for how long, then whose move it is next. */
  lead: string;
  rest: string;
  link: { label: string; to: FlagTarget };
  /** The tasks the row counts, when it counts more than one: 看这 N 项 opens exactly these in place, so the number and the list cannot differ. */
  tasks?: LeaderWorkTask[];
}
export type FlagTarget = { kind: "task"; taskId: string } | { kind: "agent"; key: string } | { kind: "tasks" } | { kind: "duty"; roleId: string } | { kind: "people" };

const quoted = (title: string) => `“${title}”`;

/**
 * The exceptions, those worth reading first, one row per kind (the design: 同一类的并成一条). Stopped agents, agents free for more than a day, work sent
 * back and left for more than a day, work nobody holds, assignments made on an older version of their task, and duties past their review date
 * (only when no decision for the owner already asks about the trials).
 */
export function flags(groups: readonly DutyGroup[], unassigned: readonly LeaderWorkTask[], staleIds: readonly string[], now: number, trialAsked: boolean,
  laterAt: ReadonlyMap<string, string> = new Map(), queuesRead = true): Flag[] {
  const stale = staleIds.length;
  const people = groups.flatMap(group => group.people);
  const agreed = (task: LeaderWorkTask) => laterAt.get(task.taskId) ?? null;
  const rows: Flag[] = [];
  const stopped = people.filter(person => person.state === "stopped");
  if (stopped.length) rows.push({
    kind: "stopped", word: "停住了", wordTone: "blocked", people: stopped, duties: [],
    who: stopped.length === 1 ? stopped[0]!.name : `${stopped.length} 个智能体`,
    lead: stopped.length === 1 ? "现在不能开工，" : `${stopped.map(person => person.name).join("、")}现在不能开工，`,
    rest: `${stopped.some(person => person.unread) ? "手上的任务没读全。" : `手上 ${stopped.reduce((sum, person) => sum + person.tasks.length, 0)} 项任务跟着停。`}接下来是你的事：看它为什么停住。`,
    link: { label: stopped.length === 1 ? "看它" : `看这 ${stopped.length} 个`, to: stopped.length === 1 ? { kind: "agent", key: stopped[0]!.key } : { kind: "people" } },
  });
  const idle = people.filter(person => person.idleMs !== null && person.idleMs > idleFlagMs).sort((a, b) => (b.idleMs ?? 0) - (a.idleMs ?? 0));
  if (idle.length) {
    const first = idle[0]!;
    const held = first.tasks.length;
    // With the read not whole, the tasks listed are some of what it holds: no count, and no single task to point at.
    const only = held === 1 && !first.unread ? first.tasks[0]! : null;
    const onlyLater = only ? agreed(only) : null;
    const longestHeld = held ? spanText(Math.max(...first.tasks.map(task => waitedMs(task) ?? 0))) : "";
    rows.push({
      kind: "idle", word: `闲了 ${spanText(first.idleMs!)}`, wordTone: "waiting", people: idle, duties: [],
      who: idle.length === 1 ? first.name : `${first.name}等 ${idle.length} 个`,
      lead: first.unread ? held ? `手上的任务没读全，读到的最久已等 ${longestHeld}，` : ""
        : !held ? "手上没有任务，" : only ? `手上有 1 项任务，已等 ${longestHeld}，` : `手上有 ${held} 项任务，最久的已等 ${longestHeld}，`,
      rest: !held ? first.unread ?? "接下来是统筹的事：派活，或者交给分工评估要不要撤。"
        : onlyLater ? `约好 ${clockText(onlyLater, now)} 再看。接下来是统筹的事：现在派它去做，或者照约定等。` : "它一直没有动。接下来是统筹的事：现在派它去做，或者换人。",
      link: only ? { label: "看这项任务", to: { kind: "task", taskId: only.taskId } } : { label: "看它", to: { kind: "agent", key: first.key } },
    });
  }
  // Work sent back and left for more than a day: what somebody holds, and what nobody took back (the task list counts both under 被打回).
  const back = people.flatMap(person => person.tasks.filter(task => task.phase === "rework" && (waitedMs(task) ?? 0) > day).map(task => ({ person: person as Person | null, task })))
    .concat(unassigned.filter(task => openTask(task) && task.phase === "rework" && (waitedMs(task) ?? 0) > day).map(task => ({ person: null, task })))
    .sort((a, b) => (waitedMs(b.task) ?? 0) - (waitedMs(a.task) ?? 0));
  if (back.length) {
    const { person, task } = back[0]!;
    const holders = [...new Set(back.flatMap(item => item.person ? [item.person] : []))];
    const loose = back.filter(item => !item.person);
    const owners = groups.filter(group => loose.some(item => item.task.owner === group.id));
    const one = back.length === 1;
    rows.push({
      kind: "back", word: "被打回", wordTone: "waiting", people: holders, duties: holders.length ? [] : owners,
      who: holders.length ? holders.length === 1 ? holders[0]!.name : `${holders.length} 个智能体` : owners.map(group => group.name).join("、") || "职责未写",
      lead: one ? `${quoted(task.title)}被打回后搁了 ${spanText(waitedMs(task)!)}。`
        : `${back.length} 项任务被打回后搁了一天以上，最久的 ${spanText(waitedMs(task)!)}${loose.length && queuesRead ? `，其中 ${loose.length} 项还没人接` : ""}。`,
      // With the queues not read, a return no one is assigned to may be waiting in a line: nobody is asked to name a person for it.
      rest: one ? person ? `之后没有再交付。接下来是${person.name}的事。` : queuesRead ? "之后还没人接。接下来是统筹的事：指定人。" : "之后没有再交付。排队情况没读到，说不准在谁那里。"
        : !loose.length ? "接下来是各自的事。"
        : !queuesRead ? loose.length === back.length ? "排队情况没读到，说不准在谁那里。" : `其中 ${loose.length} 项排队情况没读到，其余是各自的事。`
        : loose.length === back.length ? "接下来是统筹的事：指定人。" : "没人接的等统筹指定人，其余是各自的事。",
      link: one ? { label: "看这项任务", to: { kind: "task", taskId: task.taskId } } : { label: `看这 ${back.length} 项`, to: { kind: "tasks" } },
      ...(one ? {} : { tasks: back.map(item => item.task) }),
    });
  }
  const none = queuesRead ? unassigned.filter(task => openTask(task) && !task.sessionLine && task.phase !== "awaiting_assignment") : [];
  if (none.length) {
    const owners = groups.filter(group => none.some(task => task.owner === group.id));
    const longest = Math.max(...none.map(task => waitedMs(task) ?? 0));
    const each = owners.length > 1 && owners.every(group => none.filter(task => task.owner === group.id).length === 1);
    const one = none.length === 1;
    // What the task list says of the same tasks is said here too: one sent back sits under 被打回 there, one with a later look under 约好以后再看.
    const returned = none.filter(task => task.phase === "rework").length;
    const later = none.filter(task => agreed(task));
    const laterWhen = later.length ? clockText(agreed(later[0]!)!, now) : "";
    const also = one ? [returned ? "它是被打回后没人接的" : "", later.length ? `约好 ${laterWhen} 再看` : ""].filter(Boolean).join("，")
      : [returned ? `${returned} 项是被打回的` : "", later.length ? `${later.length} 项约好 ${laterWhen}${later.length > 1 ? "起" : ""} 再看` : ""].filter(Boolean).join("，");
    rows.push({
      kind: "none", word: "没人接", wordTone: "idle", people: [], duties: owners,
      who: owners.length ? owners.map(group => group.name).join("、") : "职责未写",
      lead: `名下${each ? "各有 1 项" : `有 ${none.length} 项`}任务还没人接，${longest ? `${each && none.every(task => Math.abs((waitedMs(task) ?? 0) - longest) < hour) ? "都" : one ? "" : "最久的"}等了 ${spanText(longest)}。` : ""}${also ? `${one ? "" : "其中 "}${also}。` : ""}`,
      rest: later.length === none.length ? "接下来是统筹的事：照约定到时指定人。" : "接下来是统筹的事：指定人。",
      link: one ? { label: "看这项任务", to: { kind: "task", taskId: none[0]!.taskId } } : { label: `看这 ${none.length} 项`, to: { kind: "tasks" } },
      ...(one ? {} : { tasks: [...none].sort((a, b) => (waitedMs(b) ?? 0) - (waitedMs(a) ?? 0)) }),
    });
  }
  if (stale) {
    // The tasks themselves, when every one of them is among the open tasks read: then 看这 N 项 opens exactly them.
    const known = new Map([...people.flatMap(person => person.tasks), ...unassigned].map(task => [task.taskId, task]));
    const staleTasks = staleIds.flatMap(id => known.has(id) ? [known.get(id)!] : []);
    const all = stale > 1 && staleTasks.length === stale;
    rows.push({
      kind: "stale", word: "要重新确认", wordTone: "idle", people: [], duties: groups.filter(group => group.layer === "system" && leaderTemplate(group.role)),
      who: "统筹", lead: `${stale} 项任务派出去以后改过内容，`, rest: "原来派的人要重新确认才算数。接下来是统筹的事：重新指定。",
      link: stale === 1 ? { label: "看这项任务", to: { kind: "task", taskId: staleIds[0]! } } : all ? { label: `看这 ${stale} 项`, to: { kind: "tasks" } } : { label: "看第一项", to: { kind: "task", taskId: staleIds[0]! } },
      ...(all ? { tasks: staleTasks } : {}),
    });
  }
  const due = groups.filter(group => group.role && trialText(group.role, now)?.late);
  if (due.length && !trialAsked) rows.push({
    kind: "trial", word: "该回看了", wordTone: "waiting", people: [], duties: due,
    who: due.length === 1 ? due[0]!.name : `${due.length} 项职责`, lead: "试行到了回看日，", rest: "还没有回看结论。接下来是分工的事：写回看，再交给你定去留。",
    link: { label: due.length === 1 ? "看职责" : "看第一项", to: { kind: "duty", roleId: due[0]!.id! } },
  });
  return rows;
}

/** At most five rows open under the ones that wait for the reader; the rest are said in one line (每一张列表都有上限). */
export const flagRowLimit = 5;

/** The tasks whose agreed next look the flags speak of: what nobody holds, and the one task of an agent free for more than a day. */
export function tasksToAskLater(groups: readonly DutyGroup[], unassigned: readonly LeaderWorkTask[], limit = 16): LeaderWorkTask[] {
  const idle = groups.flatMap(group => group.people).filter(person => person.idleMs !== null && person.idleMs > idleFlagMs && person.tasks.length === 1).map(person => person.tasks[0]!);
  return [...new Map([...unassigned.filter(openTask), ...idle].map(task => [task.taskId, task])).values()].slice(0, limit);
}
export function flagSummary(rows: readonly Flag[]): string {
  return rows.map(row => row.kind === "stopped" ? `${row.people.length} 个停住了` : row.kind === "idle" ? `${row.people.length} 个闲了一天多`
    : row.kind === "back" ? "被打回后搁着" : row.kind === "none" ? "有任务没人接" : row.kind === "stale" ? "要重新确认" : "试行该回看").join(" · ");
}

// ------------------------------------------------------------------------------------------------ 花了多少

export interface SpendWeek {
  /** Oldest first; today last. `null` for a day without a ledger row. */
  days: { key: string; label: string; units: number | null }[];
  week: number;
  today: number | null;
  byDuty: { id: string | null; name: string; units: number; share: number }[];
  /** Provider-reported cost over the week, or null when any day lacks it. */
  cost: number | null;
  limit: string;
}

export function spendWeek(usage: UsageOverview, roles: readonly RoleRecord[] | null, todayKey: string): SpendWeek {
  const keys: string[] = [];
  const base = Date.parse(`${todayKey}T00:00:00Z`);
  for (let index = 6; index >= 0; index -= 1) keys.push(new Date(base - index * day).toISOString().slice(0, 10));
  const daily = new Map(usage.daily.map(entry => [entry.day, entry]));
  const days = keys.map((key, index) => ({ key, label: index === 6 ? "今天" : key.slice(5), units: daily.get(key)?.inputTokens ?? null }));
  const week = days.reduce((sum, entry) => sum + (entry.units ?? 0), 0);
  const inWeek = new Set(keys);
  const byRole = new Map<string, number>();
  for (const session of usage.sessions) for (const entry of session.days)
    if (inWeek.has(entry.day)) byRole.set(session.roleId, (byRole.get(session.roleId) ?? 0) + entry.inputTokens);
  const titles = new Map((roles ?? []).map(role => [role.id, readerName(role.proposal.title)]));
  const total = [...byRole.values()].reduce((sum, value) => sum + value, 0);
  const byDuty = [...byRole].filter(([, units]) => units > 0).map(([id, units]) => ({ id, name: titles.get(id) ?? "职责未读到", units, share: total ? units / total : 0 }))
    .sort((a, b) => b.units - a.units);
  const weekDays = keys.map(key => daily.get(key)).filter(entry => !!entry);
  const cost = weekDays.length && weekDays.every(entry => entry!.costReported) ? weekDays.reduce((sum, entry) => sum + (entry!.costUsd ?? 0), 0) : null;
  const { budget } = usage;
  const limit = !budget.configured ? "没设每日上限" : budget.limitKind === "input_tokens" && budget.limit ? `每日上限 ${amountText(budget.limit)}`
    : budget.limitKind === "cost_usd" && budget.limit ? `每日费用上限 $${budget.limit.toFixed(2)}` : "每日上限没有读到";
  return { days, week, today: days[6]!.units, byDuty, cost, limit };
}

/** The reader's clock time at which the ledger's day begins (the ledger counts days in its own time zone): 08:00 for UTC read in Beijing. */
export function dayStartsAt(timeZone: string, now: number): string | null {
  const offset = zoneOffsetMinutes(timeZone, now); // minutes the zone is ahead of UTC
  const local = -new Date(now).getTimezoneOffset();
  const start = ((local - offset) % 1440 + 1440) % 1440;
  return `${pad(Math.floor(start / 60))}:${pad(start % 60)}`;
}

// ------------------------------------------------------------------------------------------------ 这周分工改了什么

export interface DutyChange { at: string; kind: "added" | "changed" | "joined" | "closed"; duty: string; text: string; roleId: string }
export const changeWindowMs = 7 * day;

/** The duties whose revisions and bindings 这周分工改了什么 reads: not one turned down, nor one put off before it ever started. A duty whose new
 * text was put off is still at work under the old one, and what changed in it is read like any other. */
export const historyDuties = (roles: readonly RoleRecord[]) => roles.filter(role => role.state !== "rejected" && (role.state !== "deferred" || takesWork(role)));

/**
 * The changes to the duties and who carries them in the last seven days, newest first: a duty added (its first trial), a duty revised (its reason, as
 * written), an agent bound to a duty, a duty closed. `nameOfSession` names a bound agent; null when it is not in the directory read.
 */
// What a revision of a duty changed, in the reader's words, by the proposal's fields (packages/contracts/src/roles.ts roleProposalFields).
const proposalParts: readonly [string, readonly string[]][] = [
  ["名字", ["title"]], ["目标", ["goal"]], ["负责范围", ["independentResponsibility", "ownerScope"]], ["开工时机", ["triggers"]], ["做法", ["workflow"]],
  ["要读的东西", ["inputs"]], ["能改的东西", ["writableAssets"]], ["要交的东西", ["deliverables"]], ["交接边界", ["handoffBoundary"]],
  ["用量上限", ["costLimit"]], ["试行期", ["trialDays", "reviewAtUtc"]], ["退出条件", ["exitCriteria"]], ["层级", ["roleClass"]],
  ["依据", ["evidence", "alternatives", "baseline", "expectedEffect"]],
];
/** The parts of a duty's description one revision changed against the one before it: 开工时机、做法. Empty when nothing can be told apart. */
export function changedParts(before: object, after: object): string[] {
  const field = (value: object, key: string) => JSON.stringify((value as Record<string, unknown>)[key] ?? null);
  return proposalParts.filter(([, keys]) => keys.some(key => field(before, key) !== field(after, key))).map(([name]) => name);
}
/** 开工时机和做法 / 开工时机、做法和依据 / 开工时机、做法等 5 处: what changed, said first. */
function partsText(parts: readonly string[]): string {
  if (parts.length > 3) return `${parts.slice(0, 2).join("、")}等 ${parts.length} 处`;
  return parts.length > 1 ? `${parts.slice(0, -1).join("、")}和${parts.at(-1)}` : parts[0] ?? "";
}

export function dutyChanges(reads: readonly { role: RoleRecord; revisions: readonly RoleRevision[]; bindings: readonly RoleSessionBinding[] }[],
  nameOfSession: (sessionId: string) => string | null, now: number): DutyChange[] {
  const changes: DutyChange[] = [];
  for (const { role, revisions, bindings } of reads) {
    const duty = readerName(role.proposal.title);
    const ordered = [...revisions].sort((a, b) => a.version - b.version);
    // A change is proposed as a candidate revision and takes effect in the next one, which carries the same text: so each revision in force is
    // compared with the one in force before it, and candidates (not yet in force) are not changes of their own.
    let inForce: RoleRevision | null = null;
    for (const revision of ordered) {
      // A reason the service wrote for itself (no Chinese in it) says nothing to the reader.
      const reason = /\p{Script=Han}/u.test(revision.reason) ? firstSentence(revision.reason) : "";
      const why = reason ? `理由：${reason}` : "";
      const at = revision.createdAtUtc, roleId = role.id;
      if (revision.state === "retired") changes.push({ at, kind: "closed", duty, roleId, text: `撤掉了${duty}这项职责。${why}` });
      else if (revision.state === "trial" || revision.state === "active") {
        if (!inForce) changes.push({ at, kind: "added", duty, roleId, text: revision.state === "trial" ? `加了${duty}这项职责，试行到 ${monthDay(revision.reviewAtUtc)}。` : `加了${duty}这项职责。` });
        else {
          const parts = changedParts(inForce.proposal, revision.proposal);
          // What changed first, then why, as the agent wrote it.
          if (parts.length) changes.push({ at, kind: "changed", duty, roleId, text: `${duty}改了${partsText(parts)}。${why}` });
          else if (inForce.state === "trial" && revision.state === "active") changes.push({ at, kind: "changed", duty, roleId, text: `${duty}转正了。${why}` });
          else if (reason && inForce.reviewAtUtc !== revision.reviewAtUtc) changes.push({ at, kind: "changed", duty, roleId, text: `${duty}的试行改到 ${monthDay(revision.reviewAtUtc)}。${why}` });
          else if (reason) changes.push({ at, kind: "changed", duty, roleId, text: `${duty}重新确认了一次，说明没改。${why}` });
          // The same text with only the service's own note (a session bound): the binding has its own row.
        }
        inForce = revision;
      }
    }
    for (const binding of bindings) {
      const who = nameOfSession(binding.sessionId);
      changes.push({ at: binding.createdAtUtc, kind: "joined", duty, roleId: role.id, text: `${duty}这项职责接上了${who && who !== duty ? who : "1 个智能体"}。` });
    }
  }
  return changes.filter(change => Date.parse(change.at) <= now).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

const sentenceEnd = /(?<=[。！？!?](?![”’」』]))/u;
/** Lines of an agent's text as readable sentences: headings, table rows and link-only lines dropped, list marks, emphasis and link targets removed. */
function readableSentences(text: string): string[] {
  return text.split(/\r?\n/u).filter(part => !/^\s*#/u.test(part))
    .map(part => part.replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/^\s*(?:[-*>]|\d+[.)])\s+/u, "").replace(/\*\*|__|`|^[*_]+|[*_]+$/gu, "").trim())
    .filter(part => part && !/^(?:[-=|:]+|观察|时间|范围)/u.test(part))
    .flatMap(line => line.split(sentenceEnd).map(part => part.trim()).filter(Boolean));
}
// A sentence that carries a raw identifier (a hash, an id) is the record's detail, not what happened.
const rawId = /[0-9a-f]{12,}|SHA-?\d|[0-9a-f]{8}-[0-9a-f]{4}-/iu;
const clip = (sentence: string) => sentence.length > 120 ? `${sentence.slice(0, 118)}…` : sentence;

/** The first sentence of something an agent wrote, as written (页面只取第一句上首屏). */
export function firstSentence(text: string): string {
  return clip(readableSentences(text).find(sentence => !rawId.test(sentence)) ?? "");
}

// The bookkeeping an agent puts before what it decided: when it read something back, a cutoff, a checksum, a version.
const bookkeeping = /SHA|校验|哈希|截止|读回|署名|版本号|原件|revision/iu;
/**
 * The first sentence of a review or a response that says a decision or a conclusion (复盘怎么说 / 统筹怎么回): sentences that only give a time, a
 * cutoff, a checksum or a version are passed over, and so is one with little left once its times and numbers are taken out. Empty when there is none.
 */
export function conclusionSentence(text: string): string {
  return clip(readableSentences(text).find(sentence => !rawId.test(sentence) && !bookkeeping.test(sentence)
    && sentence.replace(/\d+[:：.\-]?\d*|北京时间|左右|[年月日时分秒点约前后，。、：；（）()\s]/gu, "").length >= 6) ?? "");
}
