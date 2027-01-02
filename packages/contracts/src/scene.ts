import { z } from "zod";
import type { TurnDiffFile } from "./turn-diffs.js";

/**
 * The scene of a Session: what changed in its working directory, the tree of files, what it runs. Read by anyone who may read
 * the Session; writes are for the project owner and only on the owner's own Sessions.
 */
const id = z.uuid();
const tree = z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/);

/** `turn` while the Turn runs: from its start to now. After it ended: from its start to its end, so later edits are not its own. */
export const sceneRange = z.enum(["turn", "uncommitted", "branch"]);
export type SceneRange = z.infer<typeof sceneRange>;

/** `mixed`: changed during the Turn, but the engine did not report it and no command of the agent's ran then, or a terminal was used at the same time: it may be
 * the owner's. Left alone unless the owner names it (`include`). `later`: changed again after the Turn ended.
 * `unsaved`: there is no copy to go back to, or it cannot be proved that the file was not there before the Turn: too large, ignored then, from a repository
 * inside, or changed by Git on the way in (a filter, line ends). Cannot be named. */
export interface SceneKept { path: string; why: "mixed" | "later" | "unsaved" }
/** Something a command of the agent's started that still runs. `port`: it is a service and listens there. */
export interface SceneRunning { pid: number; name: string; since: string; port: number | null }
export type SceneUndo =
  | { available: true; turnId: string; files: number;
      /** What goes back when it is pressed: everything that changed during the Turn and is taken for the agent's. A file the owner changed as well meanwhile,
       * in an editor, goes back with it, so these names are shown first and it is said. */
      paths: string[];
      /** What an undo leaves as it is, said before it is pressed. */
      kept: SceneKept[];
      /** Services of the agent's that still run: they may write files again after an undo. Any other command that still runs makes the undo unavailable, with its name in `reason`. */
      running: SceneRunning[];
      /** Files that only got another name, both names among `paths`: shown as one line. When one of them is excluded, the other one stays as well. Left out when there is none. */
      moved?: Array<{ from: string; to: string }>;
      /** One sentence: why new and changed files are kept as `unsaved` this time (too many files to list before the Turn, a directory that cannot be read), and
       * whether the next Turn will be the same. When nothing at all can go back it is in `reason`. */
      unlisted?: string }
  | { available: false; reason: string;
      /** The latest undo can be taken back: offered in the place of the undo, also after a restart of either side, while its Turn is the latest one, and
       * after later Turns for as long as the files are just as the undo left them. The copy itself stays for 7 days, and `undo/:undoId/restore` works as long. */
      restore: { undoId: string; at: string; files: number } | null };

export interface SceneChanges {
  range: SceneRange; base: string | null; branch: string | null;
  files: TurnDiffFile[]; truncated: boolean; asOf: string;
  /** The working tree as read; an undo sends it back and is refused when the tree moved on. */
  tree: string | null;
  /** One sentence when this range cannot be given; `files` is then empty. */
  unavailable: string | null;
  /** Of range `turn` of a Session of one's own: the Turn this speaks of. It may be one that has only just been begun. Left out when not known. */
  turnId?: string;
  /** Changed or new files that could not be read (no permission, a filter that fails), and directories that could not be entered before the latest Turn (with a `/` at the end): to be shown by name as not read. Everything else is there as usual. Left out when there is none. */
  unread?: string[];
  undo: SceneUndo;
  /** The undos of the last 7 days in a Session of one's own, the oldest first, whichever range is asked for and while a Turn runs too. Left out when there is none, or when they could not be read. */
  undos?: SceneUndoDone[];
}
/**
 * One undo, told by its `undoId`, which is also what takes it back (`POST undo/:undoId/restore`): a `turnId` comes twice when its Turn was undone, taken back and undone again.
 * `files`: how many went back, a renamed one being two, as in `undo.files`. `restored`: null until it was taken back, which can be done once; then when, and how many
 * files came back by that. It may be fewer, down to 0: one had changed again since, was put back by hand before, or could not be written.
 */
export interface SceneUndoDone { undoId: string; turnId: string; at: string; files: number; restored: { at: string; files: number } | null }

export interface SceneTreeEntry { name: string; kind: "file" | "directory"; change: "modified" | "added" | "deleted" | null }
/** One level of the working directory; ignored files are not listed, and a symbolic link is a `file` that is not followed.
 * `truncated`: the level holds more than was returned. */
/** `root`: the Session's working directory, with the top level only, so a client can resolve full paths in replies. */
export interface SceneTree { items: SceneTreeEntry[]; truncated: boolean; root?: string }

/** `include`: paths among the `mixed` ones that the owner names to be undone as well. `exclude`: paths among `undo.paths` that stay as they are; anything else in
 * it, a path that is also in `include`, and nothing left to undo are refused. */
export const sceneUndoRequest = z.strictObject({ operationId: id, turnId: z.string().min(1).max(200), expectedTree: tree,
  include: z.array(z.string().min(1).max(4096)).max(1000).optional(), exclude: z.array(z.string().min(1).max(4096)).max(5000).optional() });
export const sceneRestoreRequest = z.strictObject({ operationId: id, expectedTree: tree });
export type SceneUndoRequest = z.infer<typeof sceneUndoRequest>;
export type SceneRestoreRequest = z.infer<typeof sceneRestoreRequest>;
export interface SceneUndone { undoId: string; undone: string[]; kept: SceneKept[]; tree: string;
  /** What stayed because of `exclude`, with the other half of a move. Not in `kept`. */
  excluded?: string[] }
export interface SceneRestored { restored: string[]; tree: string }

export interface SceneCommand {
  /** `turnId` and `nativeItemId` as the timeline entry has them. */
  entryId: string; turnId: string | null; nativeItemId: string | null;
  command: string; state: "running" | "completed" | "failed"; exitCode: number | null;
  /** The command as it was written, with its lines, for reading only: `command` is what tells two apart. Without credentials and without the shell it was handed to; at most 2,000 characters,
   * and `textCut` when there was more. Left out when it is not known, and by a service that does not say. */
  text?: string; textCut?: true;
  startedAt: string | null; endedAt: string | null;
  /** A command with a check in it: how the check came out — from the exit code, or from the run's own tally at the end of its output when the code is
   * another command's (`npm test | tail`) or not reported. Absent: no check in the command. */
  check?: boolean | null;
  /** It is not known how it came out, or it was ended from outside. `state` then says `failed`, for a client that does not know this. */
  unsure?: true;
}
/** `terminal`: started from the owner's terminal, so not one of the agent's. */
export interface SceneService { pid: number; name: string; port: number; since: string; by: "session" | "terminal" }
/**
 * The latest command that looks like a check and is over. Read from its exit code, or from what the run says of itself at the end of its output when the
 * code is another command's or not reported; never counted or guessed otherwise. One that did not pass, or of which it is not known, stays the one told
 * while the code is the same, until it has run again itself and passed: another that passes says nothing of it.
 */
export interface SceneCheck {
  command: string;
  /** Null when the exit code is not the check's own (piped on, or `|| true`), or how it ended is not known. */
  passed: boolean | null;
  /** The working tree differs from what it was when the check ended. */
  staleSinceChange: boolean;
  /**
   * Every test that failed also failed, with the same words, where the Session ran it on a copy of the code it began with. `passed` is false all the same,
   * and nothing is let through by this: such a copy may still have used what the Session changed. Left out: not known, or not of every one. At most 20 names.
   * `runs`: the same of each command these failed in, by its `nativeItemId` in `commands`: the one on the code, never the one on that copy. A test that
   * failed in two of them is counted once in all.
   */
  failedOnOldToo?: { count: number; names: string[]; runs: Array<{ nativeItemId: string; count: number; names: string[] }> };
}
export interface SceneProcesses {
  commands: SceneCommand[];
  services: SceneService[];
  check: SceneCheck | null;
  /** One sentence when who started what cannot be told; `services` is then empty. */
  unavailable: string | null;
  asOf: string;
}

/** A live frame only, never stored: read the named parts again. */
export interface SceneChangedFrame { kind: "scene.changed"; at: string; sessionId: string; sessionKey: string; seatId: string | null; what: Array<"changes" | "files" | "processes"> }
