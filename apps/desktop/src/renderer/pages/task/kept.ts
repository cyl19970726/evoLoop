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

/**
 * What words said from a button came to. `handed`: the client answered that it has them. Words leave the client once the service has them, so
 * finding nothing means "said" only then; without it the client may never have had them.
 */
export const fateOfWords = (standing: OperationStanding, handed: boolean): "said" | "pending" | "refused" | "unsure" =>
  standing.state === "refused" ? "refused" : standing.state === "pending" ? "pending" : standing.state === "applied" && handed ? "said" : "unsure";
