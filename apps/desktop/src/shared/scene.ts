/**
 * What the right half of a session asks the main process about the session's working directory. Kept in memory only, never on this computer: it is
 * read when it is looked at and read again when the service says it changed (`scene.changed`).
 */
import { z } from "zod";
import { sceneRange, type SceneChanges, type SceneProcesses, type SceneTree } from "@evoloop/contracts/scene";
import type { FileReadResult } from "@evoloop/contracts/session-media";

export const sceneRead = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("changes"), range: sceneRange }),
  /** `path` "" is the top of the working directory. */
  z.strictObject({ name: z.literal("tree"), path: z.string().max(2048) }),
  z.strictObject({ name: z.literal("file"), path: z.string().min(1).max(2048) }),
  z.strictObject({ name: z.literal("processes") }),
]);
export type SceneRead = z.infer<typeof sceneRead>;
export interface SceneReads { changes: SceneChanges; tree: SceneTree; file: FileReadResult; processes: SceneProcesses }

export type ScenePart = "changes" | "files" | "processes";
export const sceneParts: ScenePart[] = ["changes", "files", "processes"];
/** Which part of a `scene.changed` asks for which reading anew. */
export const partOf: Record<SceneRead["name"], ScenePart> = { changes: "changes", tree: "files", file: "files", processes: "processes" };
/** These parts may differ now. */
export interface ScenePush { what: ScenePart[] }
