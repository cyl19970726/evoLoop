/**
 * Everything the right-hand side asks of the outside, bound to one Session. The side draws; reading, writing and the native parts are given to it
 * (the main process's, or a test's).
 */
import { createContext, useContext } from "react";
import type { OwnSessionCheckLog } from "@evoloop/contracts/own-sessions";
import type { SceneChanges, SceneProcesses, SceneRange, SceneTree } from "@evoloop/contracts/scene";
import type { OwnSessionReview, OwnSessionReviews, OwnSessionReviewStepWhole } from "@evoloop/contracts/own-session-review";
import type { FileReadResult } from "@evoloop/contracts/session-media";
import type { PreviewOutside, PreviewRect, PreviewState, PreviewStill } from "../../../shared/preview";
import type { Zone } from "../../../shared/day";
import type { TerminalPush } from "../../../shared/terminal";
import type { Keep, Loaded } from "../view/keep";
import type { PickedElement } from "./pointed";
import type { Gathered } from "./review-steps";

export type { PreviewState };

export interface Read<T> {
  /** Null: not read yet, or not to be had. Kept while it is read again. */
  data: T | null;
  error: string | null;
  /** The code the refusal came with, where there is one. */
  code?: string | null;
  reading: boolean;
  /** Read it once more now. */
  again(): void;
}
export interface Reads {
  "scene.changes": { input: { range: SceneRange }; data: SceneChanges };
  "scene.tree": { input: { path: string }; data: SceneTree };
  "scene.file": { input: { path: string }; data: FileReadResult };
  "scene.processes": { input: Record<string, never>; data: SceneProcesses };
}
/** A sentence to show in place of what was asked for. */
/** `unanswered`: no answer came, so it is not known whether it was done. */
export interface Refused { message: string; unanswered?: boolean }
export const refused = (value: unknown): value is Refused => !!value && typeof value === "object" && "message" in value;

export interface TerminalInfo { id: string; title: string; state: "open" | "exited" }
/** As the main process sends it (shared/terminal.ts). */
export type TerminalEvent = TerminalPush;
export interface Terminals {
  /** `off`: the service opens none for this Session, and why, in its words. */
  list(): Promise<TerminalInfo[] | Refused | { off: string }>;
  open(command?: string): Promise<{ id: string } | Refused>;
  /** What closing would end besides the shell. */
  running(id: string): Promise<Array<{ pid: number; name: string }> | Refused>;
  close(id: string): Promise<Refused | null>;
  /** Watching attaches; leaving detaches and closes nothing. */
  watch(id: string, listener: (event: TerminalEvent) => void): () => void;
  input(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
}

export type Rect = PreviewRect;
export interface Preview {
  /** Puts the native view over `rect`; `width` null: as wide as the rectangle. */
  show(input: { port: number; rect: Rect; width: number | null }): void;
  /** Answered when the view is gone. */
  hide(): Promise<void> | void;
  go(input: { port: number; path: string; keep?: boolean }): void;
  back(): void;
  reload(itself?: boolean): void;
  /** A picture of the view, which stays until hidden. Null: there is nothing to take one of. */
  still(): Promise<PreviewStill | null>;
  /** What is at this place of the page the picture was taken of. */
  at(point: { x: number; y: number }): Promise<PickedElement | null>;
  live(): void;
  /** Opens the page on show in the person's own browser; `agreed`: they were asked and said yes. Null: the service is not on this computer. */
  outside: ((agreed: boolean) => Promise<PreviewOutside | Refused>) | null;
  watch(listener: (state: PreviewState) => void): () => void;
}

export interface SceneIO {
  useRead<N extends keyof Reads>(name: N, input: Reads[N]["input"] | null): Read<Reads[N]["data"]>;
  /** Whether the agent has a Turn under way. */
  useWorking(): boolean;
  /** Says one sentence to whoever is at work here, by the way the chat's box goes and with nothing else: what is picked stays in the box. Null where
   * it went; else why it did not. */
  useTell(): (words: string) => Promise<string | null>;
  /** A file of the working directory as it lies now, read once; null where it cannot be had. */
  fileNow?(path: string): Promise<FileReadResult | null>;
  /** The whole of one command: its output as far as the service keeps it. */
  command(turnId: string, nativeItemId: string): Promise<{ output: string; cut: boolean } | Refused>;
  /** `noExclude`: refused because the service does not know yet how to leave a file out; nothing was undone. */
  undo(input: { turnId: string; expectedTree: string; include: string[]; exclude?: string[] }): Promise<{ undoId: string; tree: string; files: number } | (Refused & { noExclude?: boolean })>;
  restore(input: { undoId: string; expectedTree: string }): Promise<Refused | null>;
  pullRequest(): Promise<Refused | null>;
  /** Has GitHub asked now about the pull request's checks and conflicts; what it said comes with the Session. */
  checks(): Promise<Refused | null>;
  /** The Session is asked to put right what is wrong with its pull request; and nothing more of it goes back by itself. */
  fixPullRequest(what: "checks" | "conflict"): Promise<Refused | null>;
  stopPullRequestFix(): Promise<Refused | null>;
  /** The last lines of one check's log, up to where it failed; `url` is that check's page. */
  checkLog(url: string): Promise<OwnSessionCheckLog | Refused>;
  /** What another AI made of what was changed, and who can be asked; read while `on`. */
  useReviews(on: boolean): Read<OwnSessionReviews>;
  /** Each press is answered by how it stands then. */
  review: {
    /** `after`: the last one there was, so that a press nobody answered is told from one made since. */
    ask(model: string, after: string | null): Promise<OwnSessionReviews | Refused>;
    skip(reviewId: string, findings: string[], skip: boolean): Promise<OwnSessionReviews | Refused>;
    /** Back to the Session, to be changed. Without `findings`: all nobody set aside, and it is looked at again by itself once changed. */
    fix(reviewId: string, findings?: string[]): Promise<OwnSessionReviews | Refused>;
    stop(reviewId: string): Promise<OwnSessionReviews | Refused>;
  };
  /** How one review was gone about, gathered and asked for again while there is more to come. Null: none is read. */
  useReviewSteps(reviewId: string | null): Read<Gathered>;
  /** One review of the past, whole. Null: none is read. */
  useReviewRound(reviewId: string | null): Read<OwnSessionReview>;
  /** One step with what it was given and what came back. */
  reviewStep(reviewId: string, n: number): Promise<OwnSessionReviewStepWhole | Refused>;
  /** The model last picked to look, kept on this computer. */
  useReviewer(): [string | null, (model: string) => void];
  /** The zone times are written in. */
  useZone(): Zone;
  openExternal(url: string): void;
  /** The bytes of a picture the service keeps for this Session (`scene.file` says which). */
  media(mediaId: string, variant: "thumb" | "original"): Promise<Loaded>;
  /** Copying a picture and keeping one. */
  keep: Keep;
  /** Words half typed, kept by Session on this computer. */
  useKept(key: string): [string, (text: string) => void];
  /** Null: the service does not open terminals, or not for this Session. */
  terminals: Terminals | null;
  preview: Preview | null;
}

const Context = createContext<SceneIO | null>(null);
export const SceneIOProvider = Context.Provider;
export function useIO(): SceneIO {
  const io = useContext(Context);
  if (!io) throw new Error("the right-hand side needs its reads and writes");
  return io;
}
