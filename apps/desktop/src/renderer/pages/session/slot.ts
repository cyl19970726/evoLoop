/** The right half of a session page: what it is given. The page draws the left half and owns everything that is remembered about the right one. */
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { Pointed } from "../../../shared/pointed";

export type SceneTab = "preview" | "changes" | "terminal" | "files" | "pr";
export interface SceneProps {
  sessionId: string;
  /** Null: a session of the team's, of which only changes and files are read. */
  own: OwnSession | null;
  tab: SceneTab;
  onTab(tab: SceneTab): void;
  wide: boolean;
  onWide(wide: boolean): void;
  close(): void;
  /** What stands in the chat's box now. */
  pointed: Pointed | null;
  point(next: Pointed | null): void;
  /** Says `words` about `pointed`. Null: sent; else the sentence to show. */
  say(words: string): Promise<string | null>;
  /** Why nothing can be said now; null when it can. */
  sayBlocked: string | null;
  /** A dialog or a menu of the page lies over the right half: what the system draws above the page is to be hidden. */
  covered: boolean;
}
