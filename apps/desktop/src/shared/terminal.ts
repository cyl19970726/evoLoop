/** 终端: a shell on the service's machine, in a session's own directory, carried to the page as bytes. */
export type TerminalPush =
  /** What is on screen is from before: what follows starts over. */
  | { kind: "reset" }
  | { kind: "data"; bytes: Uint8Array }
  /** `elsewhere`: another connection took the terminal over, and this one does not take it back. `code`: how the shell ended. */
  | { kind: "state"; state: "connecting" | "open" | "lost" | "exited" | "elsewhere"; code?: number };
