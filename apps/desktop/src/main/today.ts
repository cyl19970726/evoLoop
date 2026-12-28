/**
 * The readings of 今天 that no single request answers. Each says how much it reads at most, and says so when there is more: a
 * page never takes the part it got for the whole.
 */
import type { SchedEventsPage } from "@evoloop/contracts/work-board";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { computerZone, dayOf, midnightOf, writtenZone } from "../shared/day";
import type { DayClosings, OpenWork } from "../shared/resources";
import { standsAt } from "../shared/steps";
import { projectPath, ServiceError, type Api } from "./api";

/** 100 to a page: 1000 open Tasks. */
export const maxWorkPages = 10;
/** 500 to a page: 20000 events of Tasks in one day. */
export const maxEventPages = 40;

const planned = (plan: LeaderWorkTask["plan"] | undefined): Pick<OpenWork["tasks"][number], "planned"> =>
  plan?.plannedStartAt || plan?.dueAt ? { planned: { ...plan.plannedStartAt && { startAt: plan.plannedStartAt }, ...plan.dueAt && { dueAt: plan.dueAt } } } : {};

/** By which rule it is worked out here where they stand: a list kept by an older one says less, and no event tells of that. */
export const openWorkRule = 4;
/** Open Tasks, the most urgent first, in the service's own order. */
export async function readOpenWork(api: Api, projectId: string): Promise<OpenWork> {
  for (let attempt = 1; ; attempt += 1) {
    const tasks: OpenWork["tasks"] = [];
    try {
      let cursor = "";
      for (let page = 0; page < maxWorkPages; page += 1) {
        const answer = await api.read<LeaderWorkPage<LeaderWorkTask>>(projectPath(projectId, `/work-management/index?view=tasks&includeClosed=false&limit=100${cursor}`));
        tasks.push(...answer.items.map(item => ({ id: item.taskId, title: item.title, owner: item.owner ?? null, state: item.taskState, at: standsAt(item), ...planned(item.plan) })));
        if (!answer.nextCursor) return { tasks, more: false };
        cursor = `&cursor=${encodeURIComponent(answer.nextCursor)}`;
      }
      return { tasks, more: true };
    } catch (error) {
      // Something changed between two pages, and the service will not join them: start over. A list that never holds still is given as far as it got.
      if (!(error instanceof ServiceError && error.code === "WORK_INDEX_CHANGED")) throw error;
      if (attempt === 3) return { tasks, more: true };
    }
  }
}

/**
 * The zone written for the project; null where the service answers without one: none written, a name not known here, a service from before it
 * had zones, or the Hub. Answered with an error, or not at all, this throws: nothing is put in the place of what was not read.
 */
export async function readZone(api: Api, projectId: string): Promise<string | null> {
  return writtenZone((await api.read<{ timeZone?: unknown }>(projectPath(projectId))).timeZone);
}

const states = new Set(["todo", "in_progress", "done", "cancelled"]);

/** How many Tasks were made today, and those that are done now and became so today. A Task that was done, sent back and done again is one, by where it stands last. */
export async function readClosings(api: Api, projectId: string, written: string | null, now = new Date()): Promise<DayClosings> {
  const zone = written ?? computerZone(), from = encodeURIComponent(midnightOf(now, zone).toISOString());
  const last = new Map<string, { state: string; title: string; at: string }>(), came = new Set<string>();
  let after = "", more = false;
  for (let page = 1; ; page += 1) {
    const answer = await api.read<SchedEventsPage>(projectPath(projectId, `/work-board/events?category=task&limit=500&from=${from}${after}`));
    for (const event of answer.items) {
      if (event.kind === "task.created" && event.taskId) came.add(event.taskId);
      if (event.subject.kind === "task" && event.taskId && event.next && states.has(event.next)) last.set(event.taskId, { state: event.next, title: event.subject.title ?? "", at: event.at });
    }
    if (!answer.more) break;
    // Events come oldest first, so what is cut off is the newest: no list made of the rest can be called today's.
    if (page === maxEventPages) { more = true; break; }
    after = `&after=${answer.cursor}`;
  }
  const tasks = [...last].filter(([, seen]) => seen.state === "done").map(([id, seen]) => ({ id, title: seen.title, at: seen.at }));
  return { day: dayOf(now, zone), zone, tasks: tasks.sort((a, b) => b.at.localeCompare(a.at)), came: came.size, more };
}
