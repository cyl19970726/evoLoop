import { z } from "zod";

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

/** What the private configuration says about them, and who is who in that project; `improvement`: null while 改进任务 is off there, and then nobody is known to be its Leader. */
export interface WorkRuleFacts { rules: WorkRule[]; owner: string | null; improvement: import("./live-use.js").ImprovementSettings | null }

/**
 * Takes a rule back to a version somebody agreed to before: its text becomes a new version and counts at once, in one step. In between nothing is lost, and
 * a version nobody agreed to is not brought along. Not in the shared `commandSchema` (./manifests.ts).
 */
export const documentReturnCommandSchema = /* @__PURE__ */ z.strictObject({ projectId: z.uuid(), operationId: z.uuid(), type: z.literal("document.returnTo"), documentId: z.uuid(),
  expectedVersion: z.number().int().positive(), /** The version whose text it is to have again. */ revisionId: z.uuid(), reason: z.string().trim().min(1).max(4000) });

/** One page as a Run was given it: a skill at a commit of the code, or a version of a document. */
export type GivenPage = { name: string; contentHash: string } & ({ commit: string; document?: undefined } | { document: { documentId: string; revisionId: string }; commit?: undefined });

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const givenPage = new RegExp(`^([a-z0-9][a-z0-9-]{0,63}) (?:code ([0-9a-f]{40})|document (${uuid}) (${uuid})) ([0-9a-f]{64})$`);
/**
 * What a Run was given to read, as its record keeps it (`run.methodPages`): the first line is for people, the second is always written the same way and is the
 * only one that is read back, by `givenPages`.
 */
export const givenPagesDetail = (pages: readonly (GivenPage & { title: string })[]): string =>
  `这一轮读的手册页：${pages.map(page => `「${page.title.replace(/\s+/g, " ").slice(0, 100)}」`).join("、")}。\n${pages.map(({ name, commit, document, contentHash }) =>
    `${name} ${document ? `document ${document.documentId} ${document.revisionId}` : `code ${commit}`} ${contentHash}`).join("; ")}`;
/** Null: it cannot be told which versions those were, and nobody guesses. */
export function givenPages(detail: string): GivenPage[] | null {
  const lines = detail.split("\n"), found = lines.length === 2 ? lines[1]!.split("; ").map(text => givenPage.exec(text)) : [null];
  return found.every(item => item !== null) ? found.map(([, name, commit, documentId, revisionId, contentHash]) =>
    ({ name: name!, contentHash: contentHash!, ...(commit ? { commit } : { document: { documentId: documentId!, revisionId: revisionId! } }) })) : null;
}
