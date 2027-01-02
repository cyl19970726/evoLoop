/** The right half of a session's or an agent's page: what it is given. The page draws the left half and owns everything that is remembered about the right one. */
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { Pointed } from "../../../shared/pointed";

export type SceneTab = "preview" | "changes" | "terminal" | "files" | "pr";
export interface SceneProps {
  sessionId: string;
  /** Null: a session of the team's, which is only looked at: its preview, changes and files. */
  own: OwnSession | null;
  /** Null until a team agent's tab was chosen. Its first tab depends on the directory. */
  tab: SceneTab | null;
  onTab(tab: SceneTab): void;
  wide: boolean;
  onWide(wide: boolean): void;
  close(): void;
  /** Asks for the Session to be ended, as the button at the head of the page does; missing: it cannot be ended (any more). */
  end?: (() => void) | undefined;
  /** An address of this machine pressed in the chat, to be shown in the preview; `went` once it has been. `keep`: found by itself, not pressed. */
  address?: { port: number; path: string; keep?: boolean } | null;
  went?(): void;
  /** A file pressed in the chat, to be shown in the changes, or with `whole` among the files; null path: only the changes are turned to. `sought` once it has been. */
  file?: { path: string | null; whole?: boolean } | null;
  sought?(): void;
  /** 看它审 pressed outside this half: the changes are turned to with how the review is gone about open, and then `watched`. A new object each time. */
  watch?: object | null;
  watched?(): void;
  /** What stands in the chat's box now. */
  pointed: Pointed | null;
  point(next: Pointed | null): void;
  /** The person went to write in the chat's box with the small one empty: there is none for this pick. */
  away: boolean;
  /** The changes Turns made (session/edited.ts): a page of the preview's older than one is read again. */
  edited?: readonly { at: number; since: number; unsure?: true }[];
  /** The Turns as seen here (session/useEdited.ts): a file the preview shows is looked at again when one is over. */
  turns?: { began: number | null; over: number };
  /** The preview has something new that was not turned to: its tab is marked. */
  news?: boolean;
  /** A new page was found while words typed stand in the one the preview shows: 重新读取 says so, and this goes to it. */
  found?: (() => void) | null;
  /** The person said which page of the preview to look at: by a port in the terminal or on the task's page, or in the preview itself. */
  chose?(stay?: boolean): void;
  /** The preview says while an element is being picked in it. */
  picking?(on: boolean): void;
  /** A tab says when a small box comes to stand on it, and when it goes. */
  boxed(stands: boolean): void;
  /** The small box says whether words are in it; what it said last stands while a long list has it out of the page. */
  wrote(words: boolean): void;
  /** Says `words` about `pointed`. Null: sent; else the sentence to show. */
  say(words: string): Promise<string | null>;
  /** Why nothing can be said now; null when it can. */
  sayBlocked: string | null;
  /** A dialog or a menu of the page lies over the right half: what the system draws above the page is to be hidden. */
  covered: boolean;
  /** From the 任务 tab to the Task, and to who is trying it. */
  onOpenTask?(taskId: string): void;
  onOpenAgent?(memberId: string): void;
}
