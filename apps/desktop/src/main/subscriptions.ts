import type { SubscriptionsToday } from "@evoloop/contracts/subscriptions";
import { writtenZone } from "../shared/day";
import { projectPath, ServiceError, type Api } from "./api";

const nothing: SubscriptionsToday = { book: "none", day: "", timeZone: "", from: null, skipped: 0, providers: [], answeredBy: [], apart: null };

type Check = (value: unknown) => boolean;
const text: Check = value => typeof value === "string", number: Check = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const zone: Check = value => writtenZone(value) !== null, day: Check = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value);
const moment: Check = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const or = (check: Check): Check => value => value === null || check(value);
const every = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const has = (checks: Record<string, Check>): Check => value => typeof value === "object" && value !== null && Object.entries(checks).every(([key, check]) => check((value as Record<string, unknown>)[key]));
const tokens = { inputTokens: number, outputTokens: number };
/** What the page goes by. */
const whole = has({ book: value => value === "read", day, timeZone: zone, from: or(moment),
  providers: every(has({ id: text, name: text, ...tokens, state: text, instead: or(has({ by: text, since: or(moment), overADay: value => typeof value === "boolean" })), resumesAt: or(moment), lastAnswerAt: or(moment),
    sessions: every(has({ sessionId: text, ...tokens })), rest: or(has(tokens)) })),
  answeredBy: every(has({ sessionId: text, wanted: or(text), by: text, at: moment })),
  apart: or(has({ day, timeZone: zone, providers: every(has({ id: text, name: text, ...tokens })) })) });

/** A service that has no such path, or says less than is agreed, is one that does not know where the book is: the page then draws nothing of it. */
export async function readSubscriptions(api: Api, projectId: string): Promise<SubscriptionsToday> {
  let body: unknown;
  try { body = await api.read(projectPath(projectId, "/subscriptions/today")); }
  catch (error) { if (error instanceof ServiceError && ["HTTP_404", "CAPABILITY_UNAVAILABLE"].includes(error.code)) return nothing; throw error; }
  if (has({ book: value => value === "unreadable" })(body)) return { ...nothing, book: "unreadable" };
  return whole(body) ? body as SubscriptionsToday : nothing;
}
