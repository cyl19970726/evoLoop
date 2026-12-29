/** The stop a chat ends with, and what letting the agent go on would take up again. */
import { byButton } from "./goOn";
import type { Stopped } from "./Release";
import { killed, unfinished, type Row } from "./rows";
import { messageIdOf } from "./where";

export type Failure = Extract<Row, { kind: "failure" }>;

/** The stop nothing has followed yet. Words still waiting to be read do not make it old; its own words, got done by a later try that had nothing to show, do. */
export function lastStop(rows: readonly Row[]): Failure | null {
  const last = rows.findLast(row => row.kind === "failure" || row.kind === "answer" || row.kind === "group" || row.kind === "input" && row.entry.state !== "pending");
  return last?.kind === "failure" && !last.done ? last : null;
}

/** The person's own words that nobody has read yet: of `rows`, and of those still on their way. */
export const ownWaiting = (rows: readonly Row[], outgoing: ReadonlyArray<{ messageId: string; state: string; other?: boolean | undefined }>, me: string): string[] => [
  ...rows.flatMap(row => row.kind === "input" && row.entry.state === "pending" && row.entry.author.kind === "actor" && row.entry.author.id === me ? [messageIdOf(row.entry)] : []),
  ...outgoing.flatMap(item => !item.other && item.state !== "refused" ? [item.messageId] : [])];
/** As it was when stop was pressed: which words of the person's waited, and whether it was a Task's run that was going. */
export interface Pressed { waited: ReadonlySet<string>; run: boolean }
/**
 * What the line of a message that waits says while its agent is being stopped. Only words said after the press let it go on; those before them go
 * first then. No words let go a Task's run that was stopped (session-recovery.ts, `releasedByWords`).
 */
export const whileStopping = ({ waited, run }: Pressed, waiting: readonly string[]): string =>
  run ? "先排着，等它接着做了才送" : waiting.some(id => !waited.has(id)) ? "停好就送" : "先排着，你再说一句就送";

export const waitingWords = (rows: readonly Row[], outgoing: ReadonlyArray<{ state: string }>): number =>
  rows.filter(row => row.kind === "input" && row.entry.state === "pending").length + outgoing.filter(item => item.state !== "refused").length;

/**
 * What a release would take up again: the words the stopped Turn began with, not what was put into it later. Nothing is quoted when that is
 * not sure: they are above what has been read (`more`), or they are what a button said. A Task's run began with no words of anybody: its Task is named.
 */
export function stoppedWork(rows: readonly Row[], failure: Failure | null, more: boolean): Stopped | null {
  if (!failure) return null;
  const run = failure.turn.origin?.kind === "run" ? failure.turn.origin : null, { last } = failure;
  const first = rows.find(row => row.kind === "input" && row.entry.turnId === failure.turn.id && row.entry.state !== "pending");
  const began = first?.kind === "input" && !(more && rows.indexOf(first) === 0) && !byButton(first.entry.body) && !run ? first.entry.body : null;
  return { turnId: failure.turn.id, words: began, taskId: run?.taskId ?? null, halfDone: !!last && (unfinished(last) || killed(last) && failure.at === last) };
}
