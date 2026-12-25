import { DomainError } from "@evoloop/contracts/ports";
import { errorCode, redact } from "./session-messages/error-line.js";

/** node-postgres reports these with a fixed sentence and no code; without a name here the log could not tell them from any other fault. */
const uncoded: Array<[RegExp, string]> = [
  [/^timeout exceeded when trying to connect$/, "DB_POOL_TIMEOUT"],
  [/^Connection terminated( |$)/, "DB_CONNECTION_LOST"],
];
/** A stable short code for any thrown value: ours, PostgreSQL's (40P01), Node's (ECONNRESET), or the error's class. Never its text. */
export function faultCode(error: unknown): string {
  const code = errorCode(error);
  if (code !== "Error" || !(error instanceof Error)) return code;
  return uncoded.find(([text]) => text.test(error.message))?.[1] ?? code;
}

/**
 * The log of a background round that goes through the projects. A failing round used to write one fixed sentence every two seconds with neither
 * the project nor the cause. A line is written when a project starts failing with a code (also when it had been quiet for `quietMs` and comes
 * back) and then once per window. Only the platform's own error text is added, redacted; any other error is named by its code alone.
 */
export function projectFaultLog(what: string, next: string, write: (line: string) => void = line => console.error(line),
  { windowMs = 600_000, quietMs = 60_000, now = Date.now }: { windowMs?: number; quietMs?: number; now?: () => number } = {}) {
  const seen = new Map<string, { writtenAt: number; lastAt: number; held: number }>();
  return (error: unknown, projectId?: string): void => {
    const time = now(), code = faultCode(error), key = `${projectId ?? ""}:${code}`, prior = seen.get(key);
    if (prior && time - prior.lastAt <= quietMs && time - prior.writtenAt < windowMs) { prior.lastAt = time; prior.held += 1; return; }
    seen.set(key, { writtenAt: time, lastAt: time, held: 0 });
    const text = error instanceof DomainError ? ` error=${redact(error.message.replace(/\s+/g, " ").trim()).slice(0, 200)}` : "";
    write(`${what} failed: project=${projectId ?? "none"} code=${code}${text}${prior?.held ? ` (${prior.held} more since the last line)` : ""}; ${next}`);
  };
}
