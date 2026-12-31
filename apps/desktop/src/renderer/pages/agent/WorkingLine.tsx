/** The kinds of thing going on, and 环环's drawing of each: said by the strip on the box (PlanBar.tsx). */
import type { Mood } from "./Buddy";

export type Doing = "thinking" | "writing" | "command" | "edit" | "read" | "waiting" | "stopping" | "done";
export const moods: Record<Doing, Mood> = { thinking: "think", writing: "think", command: "work", edit: "work", read: "work", waiting: "wait", stopping: "rest", done: "rest" };
