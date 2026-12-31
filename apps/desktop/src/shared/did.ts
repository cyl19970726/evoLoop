import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";

/** What an agent does: a step, a thought, words of its own, a picture. A notice about the Turn is not: it says nothing of how far the agent got. */
export const did = (entry: WorkspaceEntry): boolean => entry.kind === "tool" || entry.kind === "reasoning" || entry.kind === "message" && entry.role === "assistant" || entry.kind === "notice" && entry.label === "Image generation";
