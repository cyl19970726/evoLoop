/**
 * Where 今天 was when a Task was opened from it, so that coming back leads to the same place. Kept while the window lives: numbers and an
 * id, nothing that was read.
 */
export interface Left {
  taskId: string;
  /** Where it stood among the Tasks listed. */
  index: number;
  /** How far the page was scrolled. */
  top: number;
  keyboard: boolean;
  /** Set when it was opened from 今天上线的 and not from among what waits: whether that list was opened to its whole length. */
  shipped?: { all: boolean };
  /** The same for a row of 正在做. */
  doing?: { all: boolean; /** 放着没动 was open. */ stale: boolean };
}
const left = new Map<string, Left>();
export const leaveFor = (spaceId: string, at: Left): void => { left.set(spaceId, at); };
export const leftAt = (spaceId: string): Left | null => left.get(spaceId) ?? null;
export const cameBack = (spaceId: string): void => { left.delete(spaceId); };
