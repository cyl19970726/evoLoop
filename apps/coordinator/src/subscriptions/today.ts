// What the book of the gateway and the service's own count say about today (docs/architecture/subscriptions-today.md). Pure: what was read comes in.
import type { SubscriptionsToday, SubscriptionToday, SubscriptionTokens } from "@evoloop/contracts/subscriptions";
import { KEPT_MS, type Answer, type BookRead } from "./book.js";

const NAMES: Record<string, string> = { codex: "ChatGPT", claude: "Claude", kimi: "Kimi", deepseek: "DeepSeek" };
/** An engine that refused, and the line of the book that says who it was: the same Session, so close to each other. */
const SAME_REFUSAL_MS = 10 * 60_000;
/** Several Sessions at once can be answered by it and by another one in turn: it is still in use, unless it has been silent for so long. */
const IN_TURN_MS = 5 * 60_000;
const QUARTER = 15 * 60_000;

/** The day an instant falls on; every offset is a multiple of a quarter of an hour, so one answer holds for all of it. */
export function dayFinder(timeZone: string): (time: number) => string {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }), found = new Map<number, string>();
  return time => { const quarter = Math.floor(time / QUARTER); let day = found.get(quarter); if (day === undefined) found.set(quarter, day = format.format(quarter * QUARTER)); return day; };
}
/** Whether today is the same day in both, from its first minute on. */
export function sameDay(one: (time: number) => string, other: (time: number) => string, now: number): boolean {
  for (let time = now; time > now - 25 * 4 * QUARTER; time -= QUARTER) if ((one(time) === one(now)) !== (other(time) === other(now))) return false;
  return true;
}

export interface SessionOfThread { sessionId: string; roleId: string; /** Somebody's own, and the reader is another: counted, and not listed. */ hidden: boolean }
/** What the service counted itself for one Session on one of its own days. */
export interface OwnUse extends SubscriptionTokens { sessionId: string; roleId: string; thread: string | null; engine: "codex" | "claude"; hidden: boolean }
/** A pause of an engine because its quota was used up. */
export interface QuotaPause { engine: "codex" | "claude"; openedAt: number; resetAt: number | null; thread: string | null }
export interface Read {
  book: BookRead; now: number; timeZone: string; sessions: ReadonlyMap<string, SessionOfThread>;
  own: { timeZone: string; used: OwnUse[] }; pauses: QuotaPause[];
  /** The reader is also told what everything else on this computer used. */
  withRest: boolean;
}

const none = (): SubscriptionTokens => ({ inputTokens: 0, outputTokens: 0 });
const add = (to: SubscriptionTokens, one: SubscriptionTokens) => { to.inputTokens += one.inputTokens; to.outputTokens += one.outputTokens; };
const iso = (time: number | null | undefined) => time == null ? null : new Date(time).toISOString();
const all = (one: SubscriptionTokens) => one.inputTokens + one.outputTokens;

export function subscriptionsToday({ book, now, timeZone, sessions, own, pauses, withRest }: Read): SubscriptionsToday {
  const dayOf = dayFinder(timeZone), ownDayOf = dayFinder(own.timeZone), day = dayOf(now), together = sameDay(dayOf, ownDayOf, now);
  const answers = [...book.answers].sort((one, other) => one.end - other.end), today = answers.filter(answer => dayOf(answer.end) === day);
  // One Session is counted on one side: in the book, wherever that knows it.
  const inBook = new Set(answers.map(answer => answer.thread)), direct = own.used.filter(use => (use.thread === null || !inBook.has(use.thread)) && all(use) > 0);
  const rows = new Map<string, SubscriptionTokens & { answers: number; of: Map<string, { sessionId: string; roleId: string } & SubscriptionTokens>; rest: SubscriptionTokens }>();
  const row = (id: string) => { let found = rows.get(id); if (!found) rows.set(id, found = { ...none(), answers: 0, of: new Map(), rest: none() }); return found; };
  const count = (id: string, tokens: SubscriptionTokens, session: SessionOfThread | undefined, times: number) => {
    const at = row(id), listed = session && !session.hidden;
    if (!listed && !withRest) return;
    add(at, tokens); at.answers += times;
    if (!listed) { add(at.rest, tokens); return; }
    let mine = at.of.get(session.sessionId);
    if (!mine) at.of.set(session.sessionId, mine = { sessionId: session.sessionId, roleId: session.roleId, ...none() });
    add(mine, tokens);
  };
  for (const id of Object.keys(NAMES)) row(id);
  for (const answer of answers) row(answer.by);
  for (const answer of today) count(answer.by, answer, answer.thread === null ? undefined : sessions.get(answer.thread), answer.outcome === "answered" ? 1 : 0);
  if (together) for (const use of direct) count(use.engine, use, use, 0);

  const states = new Map([...rows.keys()].map(id => [id, stateOf(id, answers, pauses, now, direct.some(use => use.engine === id), book.from)]));
  const known = Object.keys(NAMES), listed = [...rows].map(([id, { inputTokens, outputTokens, answers: times, of, rest }]): SubscriptionToday => ({ id, name: NAMES[id] ?? id, inputTokens, outputTokens, answers: times, ...states.get(id)!,
    sessions: [...of.values()].filter(one => all(one) > 0).sort((one, other) => all(other) - all(one) || one.sessionId.localeCompare(other.sessionId)), rest: withRest ? rest : null }));
  const place = ({ id }: SubscriptionToday) => known.includes(id) ? known.indexOf(id) : known.length;
  const last = new Map<string, Answer>();
  for (const answer of answers) if (answer.outcome === "answered" && answer.thread !== null && sessions.get(answer.thread)?.hidden === false) last.set(sessions.get(answer.thread)!.sessionId, answer);
  const apart = new Map<string, SubscriptionTokens>();
  if (!together) for (const use of direct) if (withRest || !use.hidden) { const sum = apart.get(use.engine) ?? none(); add(sum, use); apart.set(use.engine, sum); }
  // Also one that is only named: by whom somebody was answered yesterday evening.
  const named = new Set([...[...states.values()].map(one => one.instead?.by), ...[...last.values()].map(one => one.by)]);
  return { book: "read", day, timeZone, from: book.from !== null && dayOf(book.from) === day && dayOf(book.from - 5 * 60_000) === day ? iso(book.from) : null, skipped: book.skipped,
    providers: listed.filter(one => known.includes(one.id) || one.answers > 0 || all(one) > 0 || named.has(one.id)).sort((one, other) => place(one) - place(other) || all(other) - all(one) || one.id.localeCompare(other.id)),
    answeredBy: [...last].map(([sessionId, { wanted, by, model, end }]) => ({ sessionId, wanted, by, model, at: iso(end)! })).sort((one, other) => one.sessionId.localeCompare(other.sessionId)),
    apart: apart.size ? { day: ownDayOf(now), timeZone: own.timeZone, providers: known.filter(id => apart.has(id)).map(id => ({ id, name: NAMES[id]!, ...apart.get(id)! })) } : null };
}

/** `answers`: of the last day, in order; `from`: they begin only there. `direct`: Sessions that do not go through the gateway used it today, so it answered them. */
function stateOf(id: string, answers: readonly Answer[], pauses: readonly QuotaPause[], now: number, direct: boolean, from: number | null): Pick<SubscriptionToday, "state" | "spentSince" | "instead" | "resumesAt" | "lastAnswerAt"> {
  const last = (match: (answer: Answer) => boolean) => answers.findLast(match), first = (after: number, match: (answer: Answer) => boolean) => answers.find(answer => answer.end > after && match(answer));
  const answered = last(answer => answer.by === id && answer.outcome === "answered"), after = answered?.end ?? -Infinity;
  const inItsPlace = (answer: Answer) => answer.wanted === id && answer.by !== id && answer.outcome === "answered", other = last(inItsPlace);
  const instead = other && other.end > after ? { by: other.by, since: answered ? iso(first(after, inItsPlace)!.end) : null, overADay: !answered && from === null && !direct } : null, spent = first(after, answer => answer.by === id && answer.outcome === "spent");
  // An engine that is paused says which engine, and not whose quota: that is told by the line of the book it was refused with, or by there being no gateway in between.
  // A Session the book does not know went past the gateway only if the book goes back to when it was refused: its lines are let go after a day, and the pause may last.
  const reach = Math.max(now - KEPT_MS, from ?? 0) + SAME_REFUSAL_MS;
  const pause = pauses.find(pause => pause.thread !== null && pause.openedAt > after && (answers.some(answer => answer.by === id && answer.outcome === "spent" && answer.thread === pause.thread &&
    Math.abs(answer.end - pause.openedAt) <= SAME_REFUSAL_MS) || pause.engine === id && pause.openedAt >= reach && !answers.some(answer => answer.thread === pause.thread)));
  const said = { spentSince: null, instead: null, resumesAt: null, lastAnswerAt: iso(answered?.end) };
  if (spent || pause) return { ...said, state: "spent", spentSince: iso(spent ? answered && spent.end : pause!.openedAt), instead, resumesAt: pause?.resetAt != null && pause.resetAt > now ? iso(pause.resetAt) : null };
  if (instead && other!.end - after >= IN_TURN_MS) return { ...said, state: "others_answer", instead };
  if (answered || direct) return { ...said, state: "in_use" };
  return { ...said, state: answers.some(answer => answer.by === id || answer.wanted === id) ? "no_answer" : "quiet" };
}
