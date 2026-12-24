import { z } from "zod";

/**
 * Terminals the owner opens in the working directory of an own Session. Off unless the private configuration turns them on;
 * only that they opened and closed and who did it is recorded, never what was typed or printed.
 */
const cols = z.number().int().min(1).max(1000);
const rows = z.number().int().min(1).max(1000);

export interface Terminal {
  id: string; sessionId: string; title: string; state: "open" | "exited" | "closed"; exitCode: number | null;
  /** The command it was opened to run, and how that command ended. */
  command: string | null; commandExit: number | null;
  cols: number; rows: number; attached: boolean; createdAt: string; closedAt: string | null;
}
export interface TerminalList { items: Terminal[]; allowed: boolean; reason: string | null }
/**
 * What still runs in a terminal besides its shell (a dev server put in the background, say): closing the terminal ends these too, and the
 * page says so, with their names, before the owner closes it.
 */
export interface TerminalRunning { items: Array<{ pid: number; name: string }> }

/** `command` is typed into the shell, so it is one line without control characters. */
export const terminalOpenRequest = z.strictObject({ operationId: z.uuid(), cols, rows,
  command: z.string().trim().min(1).max(2000).regex(/^[^\u0000-\u001f\u007f]+$/, "one line, no control characters").optional() });
export type TerminalOpenRequest = z.infer<typeof terminalOpenRequest>;

/** Text frames of `.../terminals/:id/io` are control; binary frames are the bytes themselves. */
export const terminalClientFrame = z.strictObject({ type: z.literal("resize"), cols, rows });
export type TerminalClientFrame = z.infer<typeof terminalClientFrame>;
export type TerminalServerFrame =
  | { type: "ready"; replayed: number }
  | { type: "exit"; code: number | null; signal: string | null }
  | { type: "commandExit"; code: number }
  | { type: "closed"; reason: string };
