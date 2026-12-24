/** The programs still running in a terminal besides its shell (contracts/terminal.ts on the service): closing it ends them too. */
export interface TerminalRunning { items: Array<{ pid: number; name: string }> }
/** 终端: a shell on the service's machine, in a session's own directory, carried to the page as bytes. */
export type TerminalPush =
  /** What is on screen is from before: what follows starts over. */
  | { kind: "reset" }
  /** `replayed`: sent again from what the service kept, not new. What a terminal answers as it reads these is not the person's typing. */
  | { kind: "data"; bytes: Uint8Array; replayed: boolean }
  /** `elsewhere`: another connection took the terminal over, and this one does not take it back. `code`: how the shell ended; `reason`: why the
   * service closed it, in words for the person. */
  | { kind: "state"; state: "connecting" | "open" | "lost" | "exited" | "elsewhere"; code?: number; reason?: string }
  /** The command the terminal was opened to run has ended; the shell goes on. */
  | { kind: "command"; code: number }
  /** What was typed did not reach the shell, or cannot be known to have. It is not sent again. */
  | { kind: "unsent" };
