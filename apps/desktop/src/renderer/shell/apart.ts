/** Two rows of one's own Sessions can go by one name, such as one carried over to another company while the first is still going. */
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { engineNames } from "../pages/agent/who";

/**
 * What is written after the name of each row that shares it with another: its company where no other of them is of it, else its model where no other of
 * that company has it, else nothing. A row alone under its name has nothing written.
 */
export function toldApart(rows: ReadonlyArray<Pick<OwnSession, "id" | "title" | "model">>): Map<string, string> {
  return new Map(rows.flatMap((row): Array<[string, string]> => {
    const others = rows.filter(other => other.id !== row.id && other.title === row.title), ofOne = others.filter(other => other.model.runtime === row.model.runtime);
    if (!others.length) return [];
    if (!ofOne.length) return [[row.id, engineNames[row.model.runtime]]];
    return ofOne.some(other => other.model.name === row.model.name) ? [] : [[row.id, row.model.name]];
  }));
}
