/** While it is busy, words go into the running Turn or wait for it: which of the two are offered, which is lit, and which a key sends. */

export type Way = "interject" | "queue";
export const wayNames: Record<Way, string> = { interject: "插进这一轮", queue: "这轮完了再说" };
/** What each is called where the box has no room for the whole name. */
export const shortNames: Record<Way, string> = { interject: "插进去", queue: "排着" };

export interface Busy {
  busy: boolean;
  /** A stop holds the Session: everything waits, and there is nothing to choose. */
  held: boolean;
  /** The person pressed 停下 and the Turn has not ended. */
  stopping: boolean;
  /** Whether the service takes words into the running Turn. Null: not asked, or not known yet. */
  can: boolean | null;
}

export function offered({ busy, held, stopping, can }: Busy): Way[] {
  if (!busy || held) return [];
  // Never both while it is not known: one way more appears when it is.
  return can === true && !stopping ? ["interject", "queue"] : ["queue"];
}
/** The one Enter sends. Where only one is offered it is that one, and what the person chose stays as it was. */
export const litAmong = (ways: readonly Way[], chosen: Way): Way => ways.includes(chosen) ? chosen : "queue";

/** What `whenBusy` the words take. `other`: ⌘⏎, the one that is not lit, this once. */
export function whenBusy(state: Busy, chosen: Way, other: boolean): Way {
  if (state.held) return "queue";
  if (!state.busy) return "interject";
  const ways = offered(state), lit = litAmong(ways, chosen);
  return other && ways.length === 2 ? ways.find(way => way !== lit)! : lit;
}

/** What was chosen last, as written down on this computer. Never chosen: into the running Turn. */
export const rememberedWay = (text: string | null): Way => text === "queue" ? "queue" : "interject";
