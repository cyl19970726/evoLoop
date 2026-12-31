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
export type OwnSessionReviewSkipRequest = z.infer<typeof ownSessionReviewSkipRequest>;

/** `waiting`: for its turn, or for the copy of the files; `looking`; `done`; `failed`: broken off, which says nothing of the code; `stopped`: by the owner, or with the Session. */
export type OwnSessionReviewState = "waiting" | "looking" | "done" | "failed" | "stopped";
/** Who can be asked. `maker`: whose model it is; `same`: the same as the one that wrote it. */
export interface OwnSessionReviewer { model: string; name: string; runtime: RuntimeProvider; maker: string; same: boolean; default: boolean }
/** What the list of Sessions shows of the last review. What was found, and what changed since, is that of the last one that was done: one that is under way, or came to nothing, takes nothing back. */
export interface OwnSessionReviewBrief {
  id: string; state: OwnSessionReviewState; by: { model: string; name: string };
  startedAt: string; endedAt: string | null;
  /** How many places it found, and how many of them the owner has not said anything to. */
  found: number; open: number;
  /** Files changed since what it looked at; null while that is not known. */
  changedSince: number | null;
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
export interface OwnSessionReviews {
  /** The last one; null: nobody was ever asked. */
  review: OwnSessionReview | null;
  /** The last one that was done, when `review` is not: what it found still stands, and can be set aside unless another one is under way. */
  before: OwnSessionReview | null;
  reviewers: OwnSessionReviewer[];
  /** Why nobody can be asked now, in plain words. */
  blocked: string | null;
}
