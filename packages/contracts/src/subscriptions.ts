// How much of each subscription was used today, and who answers now (docs/architecture/subscriptions-today.md). Types only: the service reads the book of the gateway, the page shows this.

export interface SubscriptionTokens { /** With what was read from and written to the cache. */ inputTokens: number; outputTokens: number }
/**
 * What the last day says about one of them. `in_use`: it answers. `spent`: it refused because its quota or its money was used up, and has not answered since.
 * `others_answer`: nothing says that it is spent, and whoever asks it is answered by another one: there is only `instead` to show. `no_answer`: it was asked,
 * and neither it nor another one got to an answer. `quiet`: nobody asked it for a day.
 */
export type SubscriptionState = "in_use" | "spent" | "others_answer" | "no_answer" | "quiet";
export interface SubscriptionToday extends SubscriptionTokens {
  /** `codex`, `claude`, `kimi`, `deepseek`; another one goes by the name the gateway has for it. */
  id: string; name: string;
  /** How often it answered today, as the gateway counts. This and the tokens are of all who used it; where `rest` is null only of `sessions`. */
  answers: number;
  state: SubscriptionState;
  /** Since when it is `spent`; null in every other state, and where the book does not go back to its last answer. */
  spentSince: string | null;
  /**
   * Who answers in its place, by `id`, whether or not it is spent; null: nobody does, or it answers itself. `since`: the first such answer after the last one of its own.
   * Null where the book has none of its own; `overADay`: and the book goes back a whole day.
   */
  instead: { by: string; since: string | null; overADay: boolean } | null;
  /** When its quota is there again. Only when the service was told so by the provider itself; null: not known. */
  resumesAt: string | null;
  lastAnswerAt: string | null;
  /** The Sessions of this project that used it today, the most first. What does not go through the gateway is known of this project only. */
  sessions: ({ sessionId: string; roleId: string } & SubscriptionTokens)[];
  /**
   * What none of those used: other programs of this computer, other projects, the agents a Session started, and Sessions the reader does not see.
   * Only for the owner of the project and its coordinator; null for everybody else.
   */
  rest: SubscriptionTokens | null;
}
export interface SubscriptionsToday {
  /** `none`: nobody wrote down where the book is. `unreadable`: it is written down and makes no sense, or the book cannot be read. In both there is nothing else here. */
  book: "none" | "unreadable" | "read";
  /** The day (YYYY-MM-DD) that is counted, in the time zone of the project. */
  day: string; timeZone: string;
  /** The book begins only here, within the day: what was used before it is not counted. Null: it has the whole day. */
  from: string | null;
  /** Lines of the last day that make no sense and are not counted. */
  skipped: number;
  providers: SubscriptionToday[];
  /** Who answered each Session of this project last, within a day. `wanted` is another one: it is answered in its place for now. Null: it is not known who was asked. */
  answeredBy: { sessionId: string; wanted: string | null; by: string; model: string; at: string }[];
  /**
   * What Sessions that do not go through the gateway used, by the service's own count, when that has another day than the project: it cannot be added to the rows above.
   * Null: it is in them.
   */
  apart: { day: string; timeZone: string; providers: ({ id: string; name: string } & SubscriptionTokens)[] } | null;
}
