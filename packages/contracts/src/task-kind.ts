import { z } from "zod";

/** A Task's kind. A leaf module so manifests (Flow) can use it without importing the command index. */
export const taskKindSchema = z.enum(["implementation", "research", "validation", "defect", "documentation", "operation"]);
export type TaskKind = z.infer<typeof taskKindSchema>;
