// How something the owner said was answered: the last words of the turn it was said in.
// A turn goes on when words come in while it works; they are lines of their own kind, or follow a line nothing was done about yet. It also goes on when a job it sent off comes back: that is still the answer.
// Only finds the place and what there is to tell about it; the words themselves are given by `traces.ts`, covered.
import type { Masked } from "./mask.js";
import { blocks, openingOf, record, text, wordsOf, type Row } from "./rows.js";

export interface Answer {
  /** `none`: the turn holds no words of the agent's. `closed`: what follows could not be read. */
  state: "said" | "none" | "closed";
  /** First words, and where to open them when the place of the owner's words does not hold them: they are further on, or were written after the look. */
  text?: Masked; place?: Masked;
  /** The owner's next words came in the same turn, so this answers them too; someone else's words came in, so it may answer those too. */
  withNext: boolean; between: boolean;
  /** `stopped`: broken off. `open`: the record ends before the turn does. */
  end: "done" | "stopped" | "open";
  /** In how many turns after it, up to the owner's next words, the agent spoke. */
  later: number;
  /** The owner said something after these words. */
  nextSaid: boolean;
}

/** Words of the agent's own. When a call fails the host writes a line in its place; old records hold the lines of its subagents among its own. */
export const ownWords = (row: Row): boolean => row.type === "assistant" && row.isSidechain !== true && record(row.message)?.model !== "<synthetic>";
export function speaks(row: Row): boolean { return ownWords(row) && wordsOf(record(row.message)?.content).trim() !== ""; }

/** Follows the lines from the owner's words on, one at a time. */
export class Turn {
  readonly told = { withNext: false, between: false, end: "open" as Answer["end"], later: 0, nextSaid: false };
  /** The stretch that holds the last words; no end when nobody spoke after them. `ahead`: where the one before it begins, unless it is the first. */
  last: { from: number; to?: number; ahead?: number } | undefined;
  private readonly sent = new Set<string>();
  private from: number; private ahead: number | undefined; private inside = true; private moved = false; private counted = false;
  constructor(private readonly start: number) { this.from = start; }

  /** Takes in the line that begins at `at`; false when there is nothing more to look for. */
  follow(row: Row, at: number): boolean {
    if (at === this.start || row.isSidechain === true) return true;
    const opening = openingOf(row, false), { told } = this;
    if (opening) {
      if (this.last && this.last.to === undefined) this.last.to = at;
      const fresh = row.type === "user" && this.moved, owner = opening.speaker === "owner", own = opening.speaker === "system" && this.sent.has(/<tool-use-id>([^<]{1,200})</.exec(opening.text)?.[1] ?? "");
      if (owner) told.nextSaid = true;
      if (fresh && this.inside && told.end === "open") told.end = "stopped";
      if (owner && (fresh || !this.inside)) return false;
      if (fresh) { if (own && this.inside) told.end = "open"; else this.inside = false; this.moved = this.counted = false; }
      else if (owner) told.withNext = true;
      else if (this.inside && !own) told.between = true;
      this.ahead = this.from; this.from = at;
    } else if (row.type === "assistant") {
      this.moved = true; const said = speaks(row), message = record(row.message);
      if (!this.inside) { if (said && !this.counted) { told.later++; this.counted = true; } return true; }
      for (const block of blocks(message?.content)) if (block.type === "tool_use") this.sent.add(text(block.id));
      if (said) this.last = { from: this.from, ...(this.ahead === undefined ? {} : { ahead: this.ahead }) };
      if (ownWords(row)) told.end = message?.stop_reason === "end_turn" ? "done" : "open"; else if (told.end !== "done") told.end = "stopped";
    } else if (row.type === "user" && /^\s*\[Request interrupted/.test(wordsOf(record(row.message)?.content))) {
      this.moved = true; if (this.inside) told.end = "stopped";
    }
    return true;
  }
}
