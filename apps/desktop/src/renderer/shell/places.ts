import type { DocsAt } from "../pages/docs/DocsPage";
import type { ScheduleAt } from "../pages/schedule/SchedulePage";

/** Where the reader is. A place is listed in the sidebar only when its page exists: add the page in Shell.tsx, then the line here. */
export type Place = { kind: "today" } | { kind: "goals" } | { kind: "team"; /** TeamMember.id of the one that is opened beside the list. Kept with the place, so that going back finds it open. */ person?: string; /** Which side of it. Absent: who is in it. */ side?: "work"; /** Of who is in it: who belongs together, or what each can do. Absent: today. */ part?: "squads" | "abilities"; /** Of who belongs together: the squad that is opened, by its name in the team file. */ squad?: string; /** Of 能力: the one that is opened, by the key of its column. */ ability?: string; /** Of 协作: who was told what. Absent: where the work is stuck. */ heard?: true; /** Of where it is stuck: the Task that is opened beside the list. */ task?: string } | { kind: "agent"; /** TeamMember.id */ id: string }
  /** `from`: where going back leads. */
  /** `spread`: over the whole window. Kept with the place, so that going back finds it as it was left. */
  | { kind: "task"; id: string; from: Place; spread?: boolean }
  /** One's own, only where the service has them: a new one being written, and one that was opened. */
  | { kind: "new-session" } | { kind: "session"; id: string; from: Place }
  /** 文档: which tab, the one opened, what is being looked for, and whether all of a tab is shown. Kept with the place, so that going back finds it. */
  | ({ kind: "docs" } & DocsAt)
  /** 日程: which one is opened beside the list, or the box for a new one. */
  | ({ kind: "schedule" } & ScheduleAt);

export const places = [
  { kind: "today", name: "今天", icon: "today" },
  { kind: "goals", name: "目标与任务", icon: "task" },
  { kind: "docs", name: "文档", icon: "doc" },
  { kind: "team", name: "团队", icon: "team" },
  { kind: "schedule", name: "日程", icon: "clock" },
] as const;

export const samePlace = (a: Place, b: Place): boolean => a.kind === b.kind && ("id" in a ? a.id : "") === ("id" in b ? b.id : "");
/** The Task pages gone through are left at once. */
export const cameFrom = (place: Place): Exclude<Place, { kind: "task" }> => place.kind === "task" ? cameFrom(place.from) : place;
