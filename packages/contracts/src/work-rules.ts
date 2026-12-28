/**
 * A rule of how a project works, kept as one of its documents: which page of a kind of work it is, and who has to agree before a version of it counts
 * (docs/architecture/contracts.md, 规矩当文档存). Which documents are rules is written in the private configuration (`workRules`), each once.
 */
export interface WorkRule {
  /** The name of the page, as a Task names its method. */
  name: string; documentId: string;
  /** Whom it is for: everyone, or these names of the team. */
  members: "all" | string[];
  /** Who agrees at the least. It can only go up to the user from there, never down. */
  asks: "leader" | "user";
}
/** What stands in its document now. `taken_down`: somebody archived it, and it is as if it had never been there. `not_agreed`: nobody agreed to a version yet. */
export type RuleNow =
  | { state: "in_force"; documentId: string; revisionId: string; contentHash: string; body: string; agreedBy: string; agreedAt: string }
  | { state: "not_agreed" } | { state: "taken_down" }
  /** It is written down where it stands, and cannot be read there: that is said, and nothing takes its place. */
  | { state: "unreadable"; why: string };
/** A rule as it is told to whoever lists the pages: whose version is in force, or why there is none. */
export type RuleView = WorkRule & (Omit<Extract<RuleNow, { state: "in_force" }>, "body"> | Exclude<RuleNow, { state: "in_force" }>);
