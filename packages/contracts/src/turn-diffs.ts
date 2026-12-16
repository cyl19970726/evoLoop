export const TURN_DIFF_LIMITS = { files: 200, patchBytes: 64 * 1024, turnBytes: 512 * 1024 } as const;
export type TurnDiffChange = "add" | "delete" | "update" | "rename";
export interface TurnDiffFile {
  path: string; change: TurnDiffChange; added: number; removed: number;
  /** Unified diff of this file; null when it was dropped for size (`patchTruncated`). */
  patch: string | null; patchTruncated: boolean;
}
/** Per-Turn summary the timeline's Turn carries. */
export interface TurnDiffSummary { filesChanged: number; added: number; removed: number; truncated: boolean }
export interface TurnDiff extends TurnDiffSummary {
  projectId: string; sessionId: string; turnId: string;
  /** False while the Turn is still running or when its end was not observed. */
  complete: boolean; source: "codex-turn-diff"; files: TurnDiffFile[]; updatedAt: string;
}
export type TurnDiffRead =
  | { available: true; diff: TurnDiff }
  | { available: false; reason: string };
