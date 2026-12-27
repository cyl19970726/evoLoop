// The service looks at what runs outside it on its own, writes down what it sees and says when something is wrong (docs/architecture/outside-schedules.md).
// Before this somebody had to open the page. It is called by the pump of the alerts, which also sends them.
import { createHash } from "node:crypto";
import { endOutsideAlert, openOutsideAlert, openOutsideAlerts, outsideIsWatched, outsideRuns, recordOutsideRuns, unwatchOutside, watchOutside } from "@evoloop/adapter-postgres/outside-schedules";
import type { OutsideRoutine, OutsideTrouble } from "@evoloop/contracts/routine-health";
import type { Pool } from "pg";
import { BLIND_MS, ranSince, toWrite, unseen, verdict, type Blind, type OutsideVerdict } from "./remember.js";
import { NO_GAP_MS, type OutsideSchedules, type OwnRoutines } from "./service.js";
import { trouble, type Trouble } from "./trouble.js";
import type { OutsideAlertDetails } from "./words.js";

const MINUTE = 60_000;
/** So long the on-call has what matters most to itself. */
const ALONE_MS = 60 * MINUTE;
/** `source`: what it is read from and cannot be; null when it can. `unseen`: for so long that it is to be told. */
interface FoundItem { item: OutsideRoutine; said: OutsideVerdict | null; source: string | null; unseen: boolean }
/** What matters most, by entry: null when it was in order. `whole`: the list was known in full, so there is no more of it. */
interface Troubled { at: number; whole: boolean; troubles: Map<string, Trouble & { title: string; keeper: string; toldAt: string | null } | null> }
interface Found extends Pick<OwnRoutines, "list" | "wrong" | "notListed" | "settled"> { items: FoundItem[]; troubles: Troubled["troubles"]; /** The list makes no sense, or some of it, for so long that it is to be told. */ tellUnreadable: boolean; tellWrong: boolean }
/** One alert for each of these ways in which the list can be out of order. */
type Cause = "unreadable" | "wrong";

export class OutsideWatch {
  private lookedAt: number | null = null;
  /** Since when it looks without a gap. */
  private lookingSince = 0;
  /** By project: what the last look found, until it is told. */
  private readonly found = new Map<string, Found>();
  /** By project: what the last look that came to an end made of what matters most. */
  private readonly last = new Map<string, Troubled>();
  /** Since when something is out of sight, or wrong, at every look; when it was last looked at; when it was last in order. */
  private readonly bad = new Map<string, { since: number | null; looked: number; fineAt: number | null }>();
  /** By project: the entries that were on the list when the others were last forgotten. */
  private readonly on = new Map<string, string>();
  constructor(private readonly deps: { pool: Pool; schedules: Pick<OutsideSchedules, "own">; now?: () => Date; /** At most so often. */ everyMs?: number }) {}
  private now(): number { return (this.deps.now?.() ?? new Date()).getTime(); }

  /** Looks at what these projects stand for and writes down what is new, whether or not any alert is configured. */
  async look(projects: Iterable<string>): Promise<void> {
    const now = this.now();
    if (this.lookedAt !== null && now >= this.lookedAt && now - this.lookedAt < (this.deps.everyMs ?? MINUTE)) return;
    if (this.lookedAt === null || now < this.lookedAt || now - this.lookedAt > NO_GAP_MS) this.lookingSince = now;
    this.lookedAt = now;
    const failed: unknown[] = [];
    for (const projectId of projects) { this.found.delete(projectId); try { const found = await this.one(projectId, now); this.found.set(projectId, found); this.last.set(projectId, this.troubled(projectId, found, now)); } catch (error) { failed.push(error); } }
    if (failed.length) throw failed[0];
  }

  private async one(projectId: string, now: number): Promise<Found> {
    const { pool, schedules } = this.deps, { list, wrong, notListed, settled, items, sources, silent, listedAt, critical } = await schedules.own(projectId), ids = items.map(item => item.id), on = ids.join(" ");
    const lasts = (what: string, is: boolean) => { const blind = this.since(`${projectId} ${what}`, is, now, 0); return !!blind && now - blind.since >= BLIND_MS; };
    // A list that is not there for a moment is one that somebody is putting there.
    const gone = lasts(" none", list === "none"), found: Found = { list: list === "none" && !gone ? "unreadable" : list, wrong, notListed, settled, items: [], troubles: new Map(), tellUnreadable: false, tellWrong: false };
    if (whole(found) && this.on.get(projectId) !== on) { await unwatchOutside(pool, projectId, ids); this.on.set(projectId, on); }
    // Whoever had nothing on the list when it last made sense is not told that it, or something in it, makes none.
    if (!items.length && (whole(found) || !await outsideIsWatched(pool, projectId))) return { ...found, list: "none", wrong: 0 };
    found.tellUnreadable = lasts(" unreadable", list === "unreadable"); found.tellWrong = lasts(" wrong", wrong > 0);
    if (!items.length) return found;
    const entries = ids.map(scheduleId => ({ projectId, scheduleId }));
    let known = await outsideRuns(pool, entries);
    if (known.size < items.length) {
      // A moment before this look: what is seen in it is then never due at the same time, which would be the same row.
      await watchOutside(pool, projectId, ids, new Date(now - 1).toISOString());
      known = await outsideRuns(pool, entries);
    }
    const of = (item: OutsideRoutine) => { const before = known.get(`${projectId} ${item.id}`); return before && { ...before, listedAt, silent: silent.has(item.id) }; }, fresh = items.flatMap(item => { const before = of(item); return before ? toWrite(item, before, now) : []; });
    await recordOutsideRuns(pool, projectId, fresh);
    const last = this.last.get(projectId), after = critical.size && fresh.length ? await outsideRuns(pool, entries) : known;
    // What was not looked at since the service started is known from its alerts too. And who was told of it is asked before that alert may end.
    const open = [...critical].some(id => last?.troubles.get(id) !== null) ? await openOutsideAlerts(pool, projectId) : [];
    for (const item of items) {
      const before = of(item), source = sources.get(item.id) ?? null, blind = this.since(`${projectId} ${item.id}`, source !== null, now, item.lateMinutes * MINUTE);
      // One of a project the database does not have is not written down, and nobody is there to be told.
      if (!before) continue;
      const one = { item, source, said: verdict(item, before, now, this.lookingSince), unseen: !!blind && unseen(item, before, now, blind) };
      found.items.push(one);
      if (!critical.has(item.id)) continue;
      const kept = last?.troubles.get(item.id), told = kept === undefined ? open.filter(alert => isOf(alert, item.id)).map(asTrouble) : [];
      const is = trouble({ ...one, inSight: source === null }, after.get(`${projectId} ${item.id}`) ?? before, { kept, told }, now);
      found.troubles.set(item.id, is && { ...is, title: item.title, keeper: item.keeper, toldAt: (kept && kept.since >= is.since ? kept.toldAt : null) ?? toldOf(open, item.id, is.since) });
    }
    return found;
  }

  /** While nobody knows all that is on the list, what was not in order still is not. */
  private troubled(projectId: string, found: Found, now: number): Troubled {
    const known = whole(found), here = new Set(found.items.map(({ item }) => item.id)), before = known ? [] : [...this.last.get(projectId)?.troubles ?? []].filter(([id]) => !here.has(id));
    return { at: now, whole: known, troubles: new Map([...before, ...found.troubles]) };
  }

  /** What matters most and is still not in order an hour after it was found, for the person the project belongs to. Undefined: nobody can say now that there is none. */
  async troubles(projectId: string): Promise<OutsideTrouble[] | undefined> {
    const last = this.last.get(projectId), now = this.now();
    if (!last || now - last.at > NO_GAP_MS) return undefined;
    const due = [...last.troubles].flatMap(([id, one]) => one && now - Date.parse(one.since) >= ALONE_MS ? [{ id, ...one }] : []);
    if (!due.length) return last.whole ? [] : undefined;
    const open = await openOutsideAlerts(this.deps.pool, projectId);
    return due.map(({ id, title, keeper, what, dueAt, since, toldAt }) => ({ id, title, keeper, what, dueAtUtc: dueAt, foundAtUtc: since, toldAtUtc: toldAt ?? toldOf(open, id, since) }));
  }

  /** Null when it is in order now. A longer gap between two looks than this begins it anew: nobody knows what was in between. */
  private since(key: string, bad: boolean, now: number, gap: number): Blind | null {
    const before = this.bad.get(key), going = !!before && now - before.looked <= Math.max(gap, NO_GAP_MS);
    const is = { since: !bad ? null : going && before.since !== null ? before.since : now, looked: now, fineAt: bad ? before?.fineAt ?? null : now };
    this.bad.set(key, is);
    return is.since === null ? null : { since: is.since, sawAt: is.fineAt };
  }

  /** Opens and ends the alerts of this project after a look; between two looks there is nothing to do. */
  async tell(projectId: string): Promise<void> {
    const found = this.found.get(projectId);
    if (!found) return;
    const { pool } = this.deps, now = this.now(), at = new Date(now).toISOString(), open = await openOutsideAlerts(pool, projectId);
    const start = (kind: "outside_schedule" | "outside_list", subject: string, details: OutsideAlertDetails) =>
      openOutsideAlert(pool, { projectId, alertKey: `${kind === "outside_list" ? "outside-list" : "outside"}:${subject}:${now}`, kind, subject, openedAt: at, details });
    const end = (alertKey: string, ended: NonNullable<OutsideAlertDetails["ended"]>, details?: OutsideAlertDetails) => endOutsideAlert(pool, { projectId, alertKey, at, ended, ...(details ? { details: { ...details } } : {}) });
    const ofOne = open.filter(alert => alert.kind === "outside_schedule" && alert.details.run !== "unseen"), told = new Set(ofOne.map(alert => alert.subject));

    for (const { item, said } of found.items) {
      const before = ofOne.find(alert => alert.subject === item.id);
      if (before && said?.bad === null && ranSince(item, before.details as OutsideAlertDetails)) await end(before.alertKey, said.how);
      if (!said?.bad || before) continue;
      await start("outside_schedule", item.id, { title: item.title, keeper: item.keeper, when: item.when, run: said.bad, dueAt: said.dueAt, foundAt: said.foundAt, lastRunAt: item.atUtc, lateMinutes: item.lateMinutes,
        ...(said.afterwards ? { afterwards: true as const } : {}), ...(said.bad === "missed" && item.program?.running ? { stillRunning: true as const } : {}) });
    }
    if (whole(found)) for (const alert of ofOne) if (!found.items.some(({ item }) => item.id === alert.subject)) await end(alert.alertKey, "unlisted");

    // Out of sight: one alert for what cannot be read, whatever number of entries is read from it. It ends when each of them was really seen again, or is off the list.
    for (const alert of open) if (alert.kind === "outside_schedule" && alert.details.run === "unseen") {
      const ids = alert.details.ids as string[], here = found.items.filter(({ item }) => ids.includes(item.id));
      if (here.some(({ source }) => source !== null) || here.length < ids.length && !whole(found)) { for (const id of ids) told.add(id); continue; }
      await end(alert.alertKey, here.length ? "visible" : "unlisted", here.length ? { titles: here.map(({ item }) => item.title) } : undefined);
    }
    for (const source of new Set(found.items.flatMap(one => one.unseen && !told.has(one.item.id) ? [one.source!] : []))) {
      const under = found.items.filter(one => one.source === source && !told.has(one.item.id)).map(({ item }) => item);
      await start("outside_schedule", `unseen:${createHash("sha256").update(source).digest("hex").slice(0, 16)}`,
        { run: "unseen", ids: under.map(({ id }) => id), titles: under.map(({ title }) => title), keepers: [...new Set(under.map(({ keeper }) => keeper))], foundAt: at });
    }

    const list = async (cause: Cause, bad: boolean, over: boolean, details: OutsideAlertDetails) => {
      const before = open.find(alert => alert.kind === "outside_list" && alert.subject === cause);
      if (before && over) await end(before.alertKey, "fits"); else if (!before && bad) await start("outside_list", cause, { ...details, foundAt: at });
    };
    const unreadable = found.list === "unreadable";
    await list("unreadable", found.tellUnreadable, !unreadable, { unreadable: true });
    await list("wrong", found.tellWrong, !unreadable && !found.wrong, { wrong: found.wrong });
    // Times it does not have: what is called later is told too, by an alert of its own, and each speaks only of those that it names.
    const named = new Set<string>();
    for (const alert of open) if (alert.kind === "outside_list" && alert.details.notListed) {
      const times = alert.details.notListed as string[];
      if (whole(found) && times.every(found.settled)) await end(alert.alertKey, "fits"); else for (const time of times) named.add(time);
    }
    const more = found.notListed.filter(time => !named.has(time));
    if (more.length) await start("outside_list", `times:${more[0]}`, { notListed: more, foundAt: at });
    this.found.delete(projectId);
  }
}
/** All of the list is known: what is not among the entries is not on it. One with a mistake may be, and that is no reason to say that it is settled. */
const whole = ({ list, wrong }: Pick<Found, "list" | "wrong">): boolean => list === "none" || list === "read" && !wrong;
type OpenAlert = Awaited<ReturnType<typeof openOutsideAlerts>>[number];
const foundAt = (alert: OpenAlert): string => (alert.details as OutsideAlertDetails).foundAt ?? "";
/** It speaks of this entry: alone, or of it with others that are out of sight together. */
const isOf = (alert: OpenAlert, id: string): boolean => alert.kind === "outside_schedule" && (alert.details.run === "unseen" ? (alert.details.ids as string[]).includes(id) : alert.subject === id);
const asTrouble = (alert: OpenAlert): Trouble => { const { run, dueAt, lastRunAt } = alert.details as OutsideAlertDetails; return { what: run!, dueAt: dueAt ?? null, since: foundAt(alert), lastRunAt: lastRunAt ?? null }; };
/** When the on-call was first told of it. An alert from before it last went well, which nobody ended because none is configured any more, is not of this. */
const toldOf = (open: OpenAlert[], id: string, since: string): string | null =>
  open.filter(alert => isOf(alert, id) && foundAt(alert) >= since).flatMap(alert => alert.toldAt ?? []).sort()[0] ?? null;
