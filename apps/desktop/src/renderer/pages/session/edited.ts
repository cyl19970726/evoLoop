/**
 * When a Turn that changed files is over, so that a page the preview loaded before the change is read again (scene/stale.ts). Every time here is of
 * this computer's clock, by when the change was first seen: the preview's own times are, and the service's are not compared with them.
 */

/** A change of a Turn. `at`: when it was last seen. `since`: when the Turn was first seen: what the person did in the page from then on is theirs.
 * `unsure`: files may have changed, and nobody can tell. */
export interface Edited { at: number; since: number; unsure?: true }
/** `changed`: the Turn's own record counts files. */
export interface TurnSeen { id: string; startedAt: string | null; running: boolean; changed: boolean }
/** `edits`: a step that changes files. `command`: a command or another tool, which may. `ended`: it is over. */
export interface StepSeen { id: string; turnId: string; edits: boolean; command: boolean; ended: boolean }

export interface Watch {
  /** Turns not over yet, and what was seen of each. */
  open: Map<string, { since: number; at: number | null; commandAt: number | null }>;
  /** Turns dealt with: theirs is not looked at again. */
  over: Set<string>;
  /** Steps counted: a change once; a command when it is first seen and again when it ends, for it may write at any time between. */
  counted: Set<string>;
  /** When the latest Turn known began: one that began earlier and turns up is history read in. */
  newest: string;
  /** Turns the service is being asked about: what to take if it says files changed. */
  asked: Map<string, Edited>;
  /** When the latest Turn seen at work, or new, was first seen. */
  began?: number;
  /** Every change, not the last alone: the page may have seen none of them. A new list each time one is added. */
  edits: readonly Edited[];
}

const latest = (turns: readonly TurnSeen[], than: string): string => turns.reduce((best, turn) => (turn.startedAt ?? "") > best ? turn.startedAt! : best, than);

/** What had ended when the session was first looked at is no change: a page loaded from now on shows it. */
export function firstWatch(turns: readonly TurnSeen[], steps: readonly StepSeen[], now: number): Watch {
  const kept: Watch = { open: new Map(), over: new Set(turns.filter(turn => !turn.running).map(turn => turn.id)), counted: new Set(),
    newest: latest(turns, ""), asked: new Map(), edits: [] };
  watch(kept, turns, steps, now);
  return kept;
}

/** Takes in what the conversation holds now. Answers the Turns that ended with only commands run: what they changed is for the service to say. */
export function watch(kept: Watch, turns: readonly TurnSeen[], steps: readonly StepSeen[], now: number): string[] {
  for (const turn of turns) {
    if (!kept.over.has(turn.id) && !kept.open.has(turn.id) && (turn.running || (turn.startedAt ?? "") > kept.newest)) {
      kept.open.set(turn.id, { since: now, at: null, commandAt: null });
      kept.began = now;
    }
  }
  for (const step of steps) {
    const open = kept.open.get(step.turnId);
    if (!open) continue;
    const counted = step.command && step.ended ? `${step.id} ended` : step.id;
    if (!(step.command || step.edits) || kept.counted.has(counted)) continue;
    kept.counted.add(counted);
    if (step.command) open.commandAt = now; else open.at = now;
  }
  const ask: string[] = [], last = turns.reduce<TurnSeen | null>((best, turn) => !best || (turn.startedAt ?? "") > (best.startedAt ?? "") ? turn : best, null);
  for (const turn of turns) {
    const open = kept.open.get(turn.id);
    if (!open || turn.running) continue;
    kept.open.delete(turn.id);
    kept.over.add(turn.id);
    const { at, commandAt, since } = open;
    if (at !== null || turn.changed) kept.edits = [...kept.edits, { at: at ?? now, since }];
    // Commands alone, or one after the last change seen: the service knows what they changed.
    if (commandAt === null || (at === null ? turn.changed : commandAt < at)) continue;
    // With a later Turn there already the service answers for that one: nobody can say what this one's commands changed, and it is said at once,
    // so that it is never missing when a later change is looked at.
    if (turn.id === last?.id) { kept.asked.set(turn.id, { at: commandAt, since }); ask.push(turn.id); } else kept.edits = [...kept.edits, { at: commandAt, since, unsure: true }];
  }
  kept.newest = latest(turns, kept.newest);
  return ask;
}

/** A Turn asked about changed files, or (`unsure`) nobody can say that it did not. */
export function changedBy(kept: Watch, turnId: string, unsure: boolean): void {
  const said = kept.asked.get(turnId);
  if (said) kept.edits = [...kept.edits, unsure ? { ...said, unsure } : said];
}
