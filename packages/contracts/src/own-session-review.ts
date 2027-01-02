import { z } from "zod";
import type { RuntimeProvider } from "./runtime.js";

/** Another AI looks at what an own Session changed and tries it out (docs/architecture/own-sessions.md, 请另一个 AI 审). */
const id = /* @__PURE__ */ z.uuid();
export const ownSessionReviewRequest = /* @__PURE__ */ z.strictObject({ operationId: id,
  /** One of `reviewers`; left out, the default. */
  model: /* @__PURE__ */ z.string().min(1).max(200).optional() });
export type OwnSessionReviewRequest = z.infer<typeof ownSessionReviewRequest>;
/** `skip`: these need no change; false takes that back. */
export const ownSessionReviewSkipRequest = /* @__PURE__ */ z.strictObject({ operationId: id, reviewId: id,
  findings: /* @__PURE__ */ z.array(id).min(1).max(100), skip: z.boolean() });
/** These are to be changed by the Session that wrote them. Without `findings`: all nobody set aside, and then it is looked at again by itself, three times at most. */
export const ownSessionReviewFixRequest = /* @__PURE__ */ z.strictObject({ operationId: id, reviewId: id, findings: /* @__PURE__ */ z.array(id).min(1).max(100).optional() });
export type OwnSessionReviewFixRequest = z.infer<typeof ownSessionReviewFixRequest>;
export type OwnSessionReviewSkipRequest = z.infer<typeof ownSessionReviewSkipRequest>;

/** `waiting`: for its turn, or for the copy of the files; `looking`; `done`; `failed`: broken off, which says nothing of the code; `stopped`: by the owner, or with the Session. */
export type OwnSessionReviewState = "waiting" | "looking" | "done" | "failed" | "stopped";
/** Why it goes no further by itself: the Session changed nothing; the owner stopped it; its Turn broke off; it was looked at three times and there is still something. */
export type OwnSessionReviewRest = "unchanged" | "stopped" | "failed" | "limit";
/** How the words begin that take findings back to the Session: a conversation shows them as the button that was pressed. The findings follow, numbered, one to a line. */
export const ownSessionReviewFixLead = "另一个 AI 审了这次的改动，下面这几处请你改：";
/** How many places these words take back; null when they are others. */
export const ownSessionReviewFixPlaces = (text: string): number | null => text.startsWith(`${ownSessionReviewFixLead}\n`) ? text.split("\n").filter(line => /^\d+\. /.test(line)).length : null;
/** A GPT, wherever the engine gets it: `codex/gpt-…`. The first of them is asked unless the owner picks another one, also for what a GPT wrote: of those tried, they found the most. */
export const ownSessionReviewGpt = (model: string): boolean => /(?:^|\/)gpt(?:-[^/]*)?$/i.test(model);
/** Who can be asked. `maker`: whose model it is; `same`: the same as the one that wrote it; `default`: who is asked when nobody is picked. */
export interface OwnSessionReviewer { model: string; name: string; runtime: RuntimeProvider; maker: string; same: boolean; default: boolean }
/** What the list of Sessions shows of the last review. What was found, and what changed since, is that of the last one that was done: one that is under way, or came to nothing, takes nothing back. */
export interface OwnSessionReviewBrief {
  id: string; state: OwnSessionReviewState; by: { model: string; name: string };
  startedAt: string; endedAt: string | null;
  /** How many places it found, and how many of them the owner has not said anything to. */
  found: number; open: number;
  /** Files changed since what it looked at; null while that is not known. */
  changedSince: number | null;
  /** Left out, as the two below and a finding's `sent`, by a service that cannot have it changed. Which one in a row it is, 1 to 3: more than 1 when it was begun by itself, after the Session had changed what the one before found. */
  round?: number;
  /** All that was found has gone back to the Session; once that is done it is looked at again by itself. */
  fixing?: boolean;
  /** Why it went no further by itself; null: it was not to, or it still does. */
  rest?: OwnSessionReviewRest | null;
}
export interface OwnSessionReviewFinding {
  id: string;
  /** What goes wrong, in plain words. */
  says: string;
  /** How it was tried out; null: only read, not tried. */
  how: string | null;
  /** In the repository; null when it is about no one place. */
  file: string | null;
  /** Where that line stands now: it is looked for again when the file changed. Null: the file as a whole. */
  line: number | null;
  /** The line it is about is not there any more as it was. */
  changed: boolean;
  skipped: boolean;
  /** It has gone back to the Session to be changed. */
  sent?: boolean;
  /** Why the Session left it as it is, one line in its own words, when it was asked to change all that was found; for one the next review found again as well. Left out: it did not say, or was asked once more since. */
  left?: string;
}
/** One review whole; here `found`, `open` and `changedSince` are its own. */
export interface OwnSessionReview extends OwnSessionReviewBrief {
  /** The files it read and the commands it ran; null until it is done, and when the engine did not say. One that reads by way of scripts read none by name: `files` is null then too. */
  files: number | null; commands: number | null;
  findings: OwnSessionReviewFinding[];
  /** What it says it did not try. */
  untried: string[];
  /** Why it came to nothing. */
  problem: string | null;
}
/** One that was done, as a line in the conversation says it. */
export interface OwnSessionReviewPast { id: string; by: { model: string; name: string }; endedAt: string; /** How many places it found itself: not those the owner said earlier need no change, which `found` of the brief counts too. */ found: number; round: number }
export interface OwnSessionReviews {
  /** The last one; null: nobody was ever asked. */
  review: OwnSessionReview | null;
  /** The last one that was done, when `review` is not: what it found still stands, and can be set aside unless another one is under way. */
  before: OwnSessionReview | null;
  /** All that were done, oldest first, also the last one when it was; the newest 100. Left out by a service that does not say. */
  past?: OwnSessionReviewPast[];
  reviewers: OwnSessionReviewer[];
  /** Why nobody can be asked now, in plain words. */
  blocked: string | null;
}
