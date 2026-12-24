/**
 * What is sent from a Task's page is written down first, under the operation ID it goes with. Left, reopened or with the answer lost, the page
 * asks what became of that ID; nothing is sent a second time on a guess, and nothing is called done on one.
 */
import type { OperationStanding } from "../../../shared/bridge";

export interface Kept { operationId: string; said: string[] }

export function readKept(text: string | undefined): Kept | null {
  try {
    const { operationId, said } = JSON.parse(text ?? "") as Partial<Kept>;
    return typeof operationId === "string" && Array.isArray(said) && said.every(item => typeof item === "string") ? { operationId, said } : null;
  } catch { return null; }
}

/** Written down, then sent: however the sending ends, the ID is here to ask about. */
export function keptThenSent<T>(said: string[], keep: (kept: Kept) => void, send: (operationId: string) => Promise<T>): Promise<T> {
  const operationId = crypto.randomUUID();
  keep({ operationId, said });
  return send(operationId);
}

/** Said in this window already, by what was said of what: the button does not come back to say the same words twice. */
const told = new Set<string>();
/** Words the client has not answered for yet. */
export const going = new Set<string>();

/** What is said of which Task, as it was written then: written anew, the same button says it anew. */
export const sayKey = (taskId: string, revisionId: string, what: string) => `task-say:${taskId}:${revisionId}:${what}`;

export type SayState = "reading" | "idle" | "waiting" | "told";
export const sayState = (key: string, kept: Kept | null | undefined): SayState =>
  told.has(key) ? "told" : kept === undefined ? "reading" : kept ? "waiting" : "idle";

/** Says it, unless it is said or on its way. Returns why the client did not take it, if it did not. */
export async function sayOnce<E>(key: string, words: string, kept: Kept | null | undefined, keep: (kept: Kept | null) => void,
  send: (operationId: string) => Promise<{ ok: true } | { ok: false; error: E }>): Promise<E | null> {
  if (kept !== null || told.has(key)) return null;
  let why: E | null = null;
  await keptThenSent([words, "going"], keep, async operationId => {
    going.add(operationId);
    const answer = await send(operationId);
    going.delete(operationId);
    if (answer.ok) keep({ operationId, said: [words, "handed"] });
    else { keep(null); why = answer.error; }
  });
  return why;
}

/** What has been learned of words on their way. Once it is known, they are no longer kept. */
export function heard(key: string, kept: Kept | null | undefined, standing: OperationStanding, keep: (kept: Kept | null) => void) {
  const fate = fateOfWords(standing, kept?.said[1] === "handed");
  if (fate === "pending") return fate;
  if (fate === "said") told.add(key);
  keep(null);
  return fate;
}

/**
 * What words said from a button came to. `handed`: the client answered that it has them. Words leave the client once the service has them, so
 * finding nothing means "said" only then; without it the client may never have had them.
 */
export const fateOfWords = (standing: OperationStanding, handed: boolean): "said" | "pending" | "refused" | "unsure" =>
  standing.state === "refused" ? "refused" : standing.state === "pending" ? "pending" : standing.state === "applied" && handed ? "said" : "unsure";

/** The Task page that is up, with what is current on it: its delivery and its revision. Null: no Task page is up. */
export type PageUp = { taskId: string; now: readonly string[] } | null;

/**
 * Whether a record that no page will come back for can go, given what became of it. Left before the answer, it would count as not sent for as long
 * as this identity stays signed in. Keys are `task-out:<task>:<delivery>:…` and `task-say:<task>:<revision>:…`.
 */
export function finished(key: string, kept: Kept, standing: OperationStanding, page: PageUp): boolean {
  const [, kind, taskId, of] = /^task-(out|say):([^:]+):([^:]+):/.exec(key) ?? [];
  if (!kind || standing.state === "pending") return false;
  // What is current on the page that is up asks for itself and says what it hears; what is of an earlier one can never be said again.
  if (page && page.taskId === taskId) {
    if (page.now.includes(of!)) return false;
  } else if (kind === "say" ? fateOfWords(standing, kept.said[1] === "handed") !== "said" : standing.state !== "applied") return false;
  if (kind === "say" && fateOfWords(standing, kept.said[1] === "handed") === "said") told.add(key);
  return true;
}
