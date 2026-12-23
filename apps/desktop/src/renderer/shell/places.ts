/** Where the reader is. A place is listed in the sidebar only when its page exists: add the page in Shell.tsx, then the line here. */
export type Place = { kind: "today" } | { kind: "agent"; /** TeamMember.id */ id: string };

export const places = [
  { kind: "today", name: "今天", icon: "today" },
  // 目标与任务, 文档, 团队, 日程: not made yet.
] as const;

export const samePlace = (a: Place, b: Place): boolean => a.kind === b.kind && (a.kind !== "agent" || b.kind !== "agent" || a.id === b.id);
