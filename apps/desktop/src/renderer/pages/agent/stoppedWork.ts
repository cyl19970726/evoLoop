/** The stop a chat ends with, and what letting the agent go on would take up again. */
import { goOnWords } from "./goOn";
import type { Stopped } from "./Release";
import type { Row } from "./rows";

export type Failure = Extract<Row, { kind: "failure" }>;

/** The stop nothing has followed yet. Words still waiting to be read do not make it old. */
export function lastStop(rows: readonly Row[]): Failure | null {
  const last = rows.findLast(row => row.kind === "failure" || row.kind === "answer" || row.kind === "group" || row.kind === "input" && row.entry.state !== "pending");
  return last?.kind === "failure" ? last : null;
}

export const waitingWords = (rows: readonly Row[], outgoing: ReadonlyArray<{ state: string }>): number =>
  rows.filter(row => row.kind === "input" && row.entry.state === "pending").length + outgoing.filter(item => item.state !== "refused").length;

/**
 * What a release would take up again: the words the stopped Turn began with, not what was put into it later. Nothing is quoted when that is
 * not sure: they are above what has been read (`more`), or they are the client's own "go on".
 */
export function stoppedWork(rows: readonly Row[], failure: Failure | null, more: boolean): Stopped | null {
  if (!failure) return null;
  const first = rows.find(row => row.kind === "input" && row.entry.turnId === failure.turn.id && row.entry.state !== "pending");
  const began = first?.kind === "input" && !(more && rows.indexOf(first) === 0) && first.entry.body.trim() !== goOnWords ? first.entry.body : null;
  const step = failure.last?.kind === "tool" ? failure.last.state : null;
  return { turnId: failure.turn.id, words: began,
    halfDone: step === "running" || step === "interrupted" || step === "unknown" || step === "pending" };
}
