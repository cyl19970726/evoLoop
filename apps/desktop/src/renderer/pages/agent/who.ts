/** Who answers what is written in the box: the engine, the model and how hard it thinks, in the words the box shows. */
import type { OwnSessionModel } from "@evoloop/contracts/own-sessions";

export type Engine = "codex" | "claude";
export const engineNames: Record<Engine, string> = { codex: "Codex", claude: "Claude Code" };

/** The name the new-session page gives this model. One it does not know is written as it is: no list of names is made up here. */
export function modelName(id: string | null | undefined, engine: Engine | undefined, known: readonly OwnSessionModel[] | undefined): string | null {
  if (!id) return null;
  return known?.find(item => item.model === id && (!engine || item.runtime === engine))?.name ?? id;
}

/** `bars`: how many of the four are lit; null draws none. */
export interface Effort { word: string; bars: number | null }
const levels = new Map<string, Effort>([
  ["minimal", { word: "最低", bars: 1 }], ["low", { word: "低", bars: 1 }], ["medium", { word: "中", bars: 2 }],
  ["high", { word: "高", bars: 3 }], ["xhigh", { word: "很高", bars: 4 }], ["max", { word: "最高", bars: 4 }],
]);
/** Never set reads 默认; a word not known here is shown as the service wrote it. */
export const effortSaid = (effort: string | null): Effort => !effort ? { word: "默认", bars: null } : levels.get(effort) ?? { word: effort, bars: null };
