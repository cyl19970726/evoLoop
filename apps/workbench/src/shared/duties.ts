// The project's duties (职责) as every team page needs them: one colour per duty, and where a duty's trial stands. One read for the project, so the
// inner rail, 统筹安排 and an agent's page draw the same duty in the same colour (docs/frontend/visual-language-design.md: 身份用头像加颜色，一个职责一种颜色).
// The colours are handed out in the order the duties were created, so adding a duty never recolours the others; only the business layer takes a role
// colour, Leader stands on the text colour (`ink`). A duty this read does not know (not read yet, or the read failed) gets no colour of its own from here.
import type { RoleRecord } from "@evoloop/contracts/roles";
import { roleToneAt, roleToneFor, type AvatarShape, type IconName, type RoleTone } from "@evoloop/ui";
import { dutyGlyph } from "./dutyGlyph";
import { readerName } from "./readerNames";
import { useProjectQuery } from "./query";
import { roleClient } from "./roleClient";

export type DutyTone = RoleTone | "ink";
/** What `tone` of an avatar, a chip or a bar takes for a duty; undefined while the duties are not read (the avatar keeps its own ground). */
export type ToneOfDuty = (roleId: string | null | undefined) => DutyTone | undefined;

const maxPages = 10;
const liveStates = new Set<RoleRecord["state"]>(["trial", "active", "retirement-pending"]);

/** Every duty of the project, page by page; a cursor that does not move is a failed read, not a short list. */
export async function readDuties(projectId: string, signal?: AbortSignal): Promise<RoleRecord[]> {
  const client = roleClient("", projectId);
  const byId = new Map<string, RoleRecord>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    signal?.throwIfAborted();
    const answer = await client.list(cursor);
    if (!answer || !Array.isArray(answer.items) || answer.items.some(item => item.projectId !== projectId)) throw new Error("职责列表响应不完整");
    for (const item of answer.items) byId.set(item.id, item);
    if (!answer.nextCursor) return [...byId.values()];
    if (answer.nextCursor === cursor) throw new Error("职责列表游标没有前进");
    cursor = answer.nextCursor;
  }
  throw new Error("职责较多，没有读完");
}

/**
 * Whether a duty may be given work: on trial or ongoing, or approved before with a revision now waiting or put aside (the service lets it take work by
 * the text approved last; a trial start is recorded once any text was approved).
 */
export const takesWork = (role: Pick<RoleRecord, "state" | "trialStartedAtUtc">): boolean =>
  role.state === "trial" || role.state === "active" || (role.state === "candidate" || role.state === "deferred") && !!role.trialStartedAtUtc;

/** A duty that may be given work, with the state it stands by. */
export type OwnerDuty = RoleRecord & { standing: "trial" | "active" };

/** Of these duties, the ones that may be given work. For one with a revision waiting, the state it stands by is read from its versions. */
export async function ownerDuties(projectId: string, roles: readonly RoleRecord[]): Promise<OwnerDuty[]> {
  const client = roleClient("", projectId);
  const found = await Promise.all(roles.filter(takesWork).map(async (role): Promise<OwnerDuty | null> => {
    if (role.state === "trial" || role.state === "active") return { ...role, standing: role.state };
    const state = (await client.revisions(role.id)).filter(item => item.state === "trial" || item.state === "active").sort((a, b) => a.version - b.version).at(-1)?.state;
    return state === "trial" || state === "active" ? { ...role, standing: state } : null;
  }));
  return found.filter(role => role !== null);
}

/** A duty as a picker names it: by the name every page gives it, with the state approved last. */
export const dutyChoiceText = (role: OwnerDuty): string => `${readerName(role.proposal.title)} · ${role.standing === "trial" ? "试行" : "使用中"}`;

const createdOrder = (a: RoleRecord, b: RoleRecord) => a.createdAtUtc.localeCompare(b.createdAtUtc) || a.id.localeCompare(b.id);

/**
 * The colour of each duty. Business duties that are established or on trial take the eight role colours in the order they were created; a ninth shares
 * the first one's. Leader (`templateKey` lead) and the other system duties stand on `ink`. A duty that is proposed or closed keeps a stable colour from
 * its id, so an old agent of a closed duty is still coloured, without taking a place in the order.
 */
export function dutyTones(roles: readonly RoleRecord[]): Map<string, DutyTone> {
  const tones = new Map<string, DutyTone>();
  let next = 0;
  for (const role of [...roles].sort(createdOrder)) {
    if (role.proposal.roleClass === "system") tones.set(role.id, "ink");
    else if (liveStates.has(role.state)) { tones.set(role.id, roleToneAt(next)); next += 1; }
    else tones.set(role.id, roleToneFor(role.id));
  }
  return tones;
}

/**
 * Where a duty's trial stands on a given day. `due` is a trial whose review date is behind today, by the reader's calendar: on the review date itself the
 * trial is still `trial` (the span below says 就是今天), so the chip, the count beside 职责 and the bar never disagree about the same day.
 */
export type TrialStanding = "trial" | "due" | "active" | "closing" | "other";
export function trialStanding(role: Pick<RoleRecord, "state" | "reviewAtUtc">, now: number): TrialStanding {
  if (role.state === "active") return "active";
  if (role.state === "retirement-pending") return "closing";
  if (role.state !== "trial") return "other";
  const review = Date.parse(role.reviewAtUtc);
  return Number.isFinite(review) && calendarDaysBetween(review, now) >= 1 ? "due" : "trial";
}

export const trialStandingText: Record<TrialStanding, string> = { trial: "试行中", due: "待回看", active: "持续职责", closing: "待交接关闭", other: "未在试行" };

/** How many duties are on trial with their review date behind them: the number beside 职责 in the team's inner rail. */
export function reviewDueCount(roles: readonly RoleRecord[], now: number): number {
  return roles.filter(role => trialStanding(role, now) === "due").length;
}

/** Whole days between two moments, by the reader's calendar: 0 the same day, 5 when `later` is five days after `earlier`. */
export function calendarDaysBetween(earlier: number, later: number): number {
  const day = (at: number) => { const d = new Date(at); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  return Math.round((day(later) - day(earlier)) / 86_400_000);
}

export interface TrialSpan {
  /** `MM-DD` of the day the trial began, or null when the record has no start. */
  startLabel: string | null;
  reviewLabel: string;
  /** Share of the bar before the review date, 0–100; 100 while the review date is still ahead. */
  beforeReview: number;
  /** Days past the review date; 0 when it is today or ahead. */
  overdueDays: number;
  /** Days until the review date; 0 when it is today or behind. */
  daysLeft: number;
  /** The whole figure in words, for a screen reader. */
  label: string;
}

const monthDay = (at: number) => { const d = new Date(at); return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/**
 * A trial as a span of time: from its start to today, with the review date on it. Null when the duty is not on trial or its dates cannot be read; the
 * caller then draws no bar rather than a made-up one.
 */
export function trialSpan(role: Pick<RoleRecord, "state" | "trialStartedAtUtc" | "reviewAtUtc">, now: number): TrialSpan | null {
  if (role.state !== "trial") return null;
  const review = Date.parse(role.reviewAtUtc);
  if (!Number.isFinite(review)) return null;
  const start = role.trialStartedAtUtc ? Date.parse(role.trialStartedAtUtc) : Number.NaN;
  const overdueDays = Math.max(0, calendarDaysBetween(review, now));
  const daysLeft = Math.max(0, calendarDaysBetween(now, review));
  const started = Number.isFinite(start) && start < review;
  const beforeReview = !overdueDays ? 100 : started && now > start ? Math.max(8, Math.min(92, ((review - start) / (now - start)) * 100)) : 50;
  const startLabel = started ? monthDay(start) : null;
  const reviewLabel = monthDay(review);
  const label = `${startLabel ? `试行从 ${startLabel} 开始，` : "试行"}回看日 ${reviewLabel}${overdueDays ? `，已过 ${overdueDays} 天` : daysLeft ? `，还有 ${daysLeft} 天` : "，就是今天"}`;
  return { startLabel, reviewLabel, beforeReview, overdueDays, daysLeft, label };
}

/**
 * Before the review date, how far a trial has come from its start towards that date, 0–100; null when the start is not recorded or the review date is
 * not ahead of it. (After the review date `trialSpan` places it.)
 */
export function trialElapsed(role: Pick<RoleRecord, "trialStartedAtUtc" | "reviewAtUtc">, now: number): number | null {
  const start = role.trialStartedAtUtc ? Date.parse(role.trialStartedAtUtc) : Number.NaN;
  const review = Date.parse(role.reviewAtUtc);
  if (!Number.isFinite(start) || !Number.isFinite(review) || review <= start) return null;
  return Math.max(0, Math.min(100, ((now - start) / (review - start)) * 100));
}

export interface Duties {
  /** Null while the duties are not read, or when the first read failed. */
  roles: readonly RoleRecord[] | null;
  failed: boolean;
  /** What is shown is an earlier answer: the reread failed. */
  stale: boolean;
  toneOf: ToneOfDuty;
  /** The figure an avatar of this duty carries (what kind of work it does); a person while the duties are not read or the duty is not among them. */
  glyphOf(roleId: string | null | undefined): IconName;
  /** How an avatar draws an agent known only by its duty (a task's owner): the duty's colour, its figure, a square for a system duty. */
  lookOf(roleId: string | null | undefined): { tone: DutyTone | undefined; glyph: IconName; shape: AvatarShape };
  byId(roleId: string | null | undefined): RoleRecord | null;
  reread(): void;
}

/** The project's duties, read once and shared (one query key). `enabled` false reads nothing, for a page that is not on screen. */
export function useDuties(projectId: string, enabled = true): Duties {
  const read = useProjectQuery(projectId, ["duties"], signal => readDuties(projectId, signal), { enabled });
  const roles = read.data ?? null;
  const tones = roles ? dutyTones(roles) : null;
  const index = roles ? new Map(roles.map(role => [role.id, role] as const)) : null;
  // A duty the read does not list (an agent bound to a duty of another page of history) still gets a stable colour once the read is in.
  const toneOf: ToneOfDuty = roleId => !roleId || !tones ? undefined : tones.get(roleId) ?? roleToneFor(roleId);
  return {
    roles, failed: read.isError && !roles, stale: read.isError && !!roles,
    toneOf,
    glyphOf: roleId => dutyGlyph(roleId && index ? index.get(roleId)?.proposal : null),
    lookOf: roleId => {
      const role = roleId && index ? index.get(roleId) : undefined;
      return { tone: toneOf(roleId), glyph: dutyGlyph(role?.proposal), shape: role?.proposal.roleClass === "system" ? "square" : "circle" };
    },
    byId: roleId => roleId && index ? index.get(roleId) ?? null : null,
    reread: () => { void read.refetch(); },
  };
}
