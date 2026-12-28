// How much of each subscription was used today, and who answers now (docs/architecture/subscriptions-today.md). It only reads, and only when somebody asks.
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { quotaPauses, sessionsOfThreads, usedOnDay } from "@evoloop/adapter-postgres/subscriptions";
import type { SubscriptionsToday } from "@evoloop/contracts/subscriptions";
import { DomainError } from "@evoloop/contracts/ports";
import { isProjectMember, type Principal } from "@evoloop/contracts";
import { z } from "zod";
import { tail } from "../outside-schedules/reads.js";
import { GatewayBook, type BookRead } from "./book.js";
import { dayFinder, subscriptionsToday } from "./today.js";

/** Where it is written down which file the book is: beside the private configuration, under a fixed name. In it, a name an older version does not know would stop that version from starting. */
export const besideConfiguration = (configuration: string | undefined): string | null => configuration ? join(dirname(configuration), "gateway-usage.json") : null;
const pointer = z.strictObject({ file: z.string().max(4096).refine(path => isAbsolute(path) && !path.includes("\0")) });

/** Whether this reader is told what everything else on this computer used: the person the project belongs to is, and its coordinator, who gets the notices of results. */
export const seesRest = ({ projectOwners, leaderResultNotices }: { projectOwners: readonly { projectId: string; actorId: string }[]; leaderResultNotices?: { targets: readonly { projectId: string; receiverActorId: string }[] } | null | undefined }, projectId: string, { actorId, identityKind }: Principal): boolean =>
  identityKind === "human" && projectOwners.some(owner => owner.projectId === projectId && owner.actorId === actorId) || !!leaderResultNotices?.targets.some(target => target.projectId === projectId && target.receiverActorId === actorId);

export interface SubscriptionsDeps {
  /** The file that names the book; null: there is no private configuration. */
  pointer: string | null;
  pool: Parameters<typeof usedOnDay>[0];
  /** The zone a project counts its days in, and the one the service counts its own use in. */
  timeZone(projectId: string): Promise<string | null>; ownTimeZone(): Promise<string>;
  /** Of these Sessions, those that are somebody's own and not this reader's. */
  hidden(projectId: string, sessionIds: readonly string[], actorId: string): Promise<readonly string[]>;
  seesRest(projectId: string, principal: Principal): Promise<boolean>;
  now?: () => number; log?: (line: string) => void; /** One reading serves everybody who asks for so long. */ keepMs?: number;
}

export class Subscriptions {
  private book: GatewayBook | null = null;
  private kept: { at: number; look: Promise<"none" | "unreadable" | BookRead> } | null = null;
  private said = "";
  constructor(private readonly deps: SubscriptionsDeps) {}

  async read(principal: Principal, projectId: string): Promise<SubscriptionsToday> {
    if (!isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "Project membership is required");
    const now = this.now(), timeZone = await this.deps.timeZone(projectId) ?? "UTC", book = await this.look(now);
    if (typeof book === "string") return { book, day: dayFinder(timeZone)(now), timeZone, from: null, skipped: 0, providers: [], answeredBy: [], apart: null };
    const ownTimeZone = await this.deps.ownTimeZone(), threads = [...new Set(book.answers.flatMap(({ thread }) => thread ?? []))];
    const [found, used, pauses] = await Promise.all([sessionsOfThreads(this.deps.pool, projectId, threads), usedOnDay(this.deps.pool, projectId, dayFinder(ownTimeZone)(now)), quotaPauses(this.deps.pool, projectId)]);
    const hidden = new Set(await this.deps.hidden(projectId, [...new Set([...found, ...used].map(({ sessionId }) => sessionId))], principal.actorId));
    return subscriptionsToday({ book, now, timeZone, pauses, withRest: await this.deps.seesRest(projectId, principal).catch(() => false), own: { timeZone: ownTimeZone, used: used.map(use => ({ ...use, hidden: hidden.has(use.sessionId) })) },
      sessions: new Map(found.map(({ thread, sessionId, roleId }) => [thread, { sessionId, roleId, hidden: hidden.has(sessionId) }])) });
  }

  private now() { return this.deps.now?.() ?? Date.now(); }
  /** One reading at a time: the book remembers where it stopped. */
  private look(now: number): Promise<"none" | "unreadable" | BookRead> {
    const before = this.kept;
    if (!before || now - before.at >= (this.deps.keepMs ?? 15_000) || now < before.at) this.kept = { at: now, look: Promise.resolve(before?.look).then(() => this.lookNow(now)).catch(() => this.unreadable("reading it failed")) };
    return this.kept!.look;
  }
  private async lookNow(now: number): Promise<"none" | "unreadable" | BookRead> {
    if (!this.deps.pointer) return "none";
    try { await stat(this.deps.pointer); }
    catch (error) { const { code } = error as NodeJS.ErrnoException; return code === "ENOENT" || code === "ENOTDIR" ? "none" : this.unreadable("gateway-usage.json cannot be read"); }
    const written = await tail(this.deps.pointer, 64 * 1024);
    let value: unknown;
    try { value = written?.whole ? JSON.parse(written.text) : null; } catch { value = null; }
    const parsed = pointer.safeParse(value);
    if (!parsed.success) return this.unreadable("gateway-usage.json is not { \"file\": \"<full path>\" }");
    if (this.book?.path !== parsed.data.file) this.book = new GatewayBook(parsed.data.file);
    const book = await this.book.read(now);
    if (!book) return this.unreadable("the file it names cannot be read");
    this.said = "";
    return book;
  }
  /** Once for each new reason, and never with a path or a value. */
  private unreadable(why: string): "unreadable" { if (why !== this.said) this.deps.log?.(`The book of the gateway is not read: ${why}.`); this.said = why; return "unreadable"; }
}
