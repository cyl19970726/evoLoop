// Where the reader is: the space (outer rail), the section (inner rail) and the page. Pure, so the rails, the
// mobile tab bar and the tests agree. Labels follow docs/frontend/principles.md (界面用语): Session → 智能体.
// The three spaces are DEC-057 (docs/frontend/core-layout-design.md): 今天, 工作, 团队.
import type { IconName } from "@evoloop/ui";
import { href, parseRoute, type Route, type Section } from "../../shared/routes";

export type Space = "today" | "work" | "team";
/** The outer rail and the narrow tab bar, in order. */
export const spaces: readonly Space[] = ["today", "work", "team"];
export const spaceLabels: Record<Space, string> = { today: "今天", work: "工作", team: "团队" };

export interface NavItem {
  section: Section; label: string;
  /** The entry's icon in the inner rail (the design drawing's set, packages/ui Icon). */
  icon?: IconName;
  /** Listed only while the project has something there (records, or a configured backend); the page the reader is on stays listed. */
  optional?: true;
}

/**
 * 今天 is one page (step 5 of the implementation order): 今日简报, 等你处理的 (the complete list, with the operations whose result is unknown),
 * 结果是否有效 and the 里程碑 table. It has no sections: its inner rail lists the briefs by day (features/overview/TodayRail.tsx). 目标与里程碑
 * (`/journey`) and 结果未知的操作 (`/operations`) take no place of their own; each is reached from its row on 今天. `/inbox` opens the list on 今天.
 */
export const todayNavigation: readonly NavItem[] = [];

/** 工作: 任务, 文档, 日程; 知识空间 joins after 文档 once the project has a knowledge backend. */
export const workNavigation: readonly NavItem[] = [
  { section: "work", label: "任务", icon: "work" },
  { section: "documents", label: "文档", icon: "document" },
  { section: "knowledge", label: "知识空间", icon: "library", optional: true },
  { section: "schedules", label: "日程", icon: "calendar" },
];

/**
 * 团队: 统筹安排, 职责, 复盘 (step 6 of the implementation order). 分工讨论 is part of 复盘 now: it takes no entry of its own, its page (`/discussions`) is
 * opened from 复盘 and highlights 复盘. The agent directory is the object list under 统筹安排.
 */
export const teamNavigation: readonly NavItem[] = [
  { section: "arrangement", label: "统筹安排", icon: "grid" },
  { section: "roles", label: "职责", icon: "id-card" },
  { section: "reviews", label: "复盘", icon: "history" },
];

export const spaceNavigation: Record<Space, readonly NavItem[]> = { today: todayNavigation, work: workNavigation, team: teamNavigation };

/** The pages the account (设置) menu opens, in its order. What the platform maintains takes no place in a space. */
export const accountMenuNavigation: readonly NavItem[] = [
  { section: "settings", label: "项目设置" },
  { section: "runtime", label: "运行与接入" },
  { section: "connectors", label: "微信连接" },
  { section: "collaboration", label: "协作回执" },
];

/** The entries to list: optional ones only when the project has records or a configured backend there, or the reader is on that page. */
export function listedEntries(items: readonly NavItem[], present: ReadonlySet<Section> | undefined, current: Section | null): readonly NavItem[] {
  return items.filter(item => !item.optional || present?.has(item.section) || current === item.section);
}

/** The page each section shows in the header and the browser title. */
export const sectionLabels: Record<Section, string> = {
  overview: "今天", work: "任务", "create-task": "新建任务", inbox: "今天", task: "任务", documents: "过程文档",
  document: "文档", knowledge: "知识空间", sessions: "智能体", journey: "目标与里程碑", discussions: "分工讨论", reviews: "组织复盘",
  collaboration: "协作回执", runtime: "运行与接入", arrangement: "统筹安排", schedules: "日程", roles: "职责", repository: "仓库规范",
  operations: "结果未知的操作", evaluations: "评价与后果", settings: "项目设置", connectors: "微信连接", go: "跳到", "not-found": "找不到页面",
};

/** `/sessions` with no agent selected shows 统筹安排, the same page as `/arrangement`. */
const isArrangement = (route: Pick<Route, "section" | "session">) => route.section === "arrangement" || route.section === "sessions" && !route.session;
/** `/runtime?session=owned:…` is an old conversation link (redirected to /sessions); `?session={uuid}` is 运行与接入. */
const isOldConversation = (route: Pick<Route, "section" | "session">) => route.section === "runtime" && !!route.session?.includes(":");

/** What the narrow top bar and the browser title call the page. */
export function pageLabel(route: Pick<Route, "section" | "session">): string {
  return isArrangement(route) ? sectionLabels.arrangement : isOldConversation(route) ? sectionLabels.sessions : sectionLabels[route.section];
}

const todaySections: readonly Section[] = ["overview", "journey", "inbox", "operations"];
const workSections: readonly Section[] = ["work", "task", "create-task", "evaluations", "documents", "document", "knowledge", "schedules"];
const teamSections: readonly Section[] = ["sessions", "arrangement", "roles", "reviews", "discussions"];

/**
 * The space a page belongs to. Null for the pages of the account menu (项目设置, 运行与接入, 微信连接, 协作回执, and 仓库规范,
 * whose address goes to 项目设置) and for an address that names no page: they belong to no space, and the shell stays
 * in the one the reader was in.
 */
export function spaceOf(route: Route): Space | null {
  if (teamSections.includes(route.section) || isOldConversation(route)) return "team";
  if (todaySections.includes(route.section)) return "today";
  if (workSections.includes(route.section)) return "work";
  return null;
}

/**
 * The navigation entry a page highlights: a task (and an evaluation opened from one) highlights 任务, a document 文档,
 * 统筹安排 both of its addresses; a milestone's detail (目标与里程碑) and 结果未知的操作 highlight 今天, from whose rows they are
 * opened; 分工讨论 highlights 复盘, which it is part of. An agent's conversation highlights the agent's own row in the directory, so no entry.
 */
export function entryOf(route: Pick<Route, "section" | "session">): Section | null {
  const { section } = route;
  if (section === "journey" || section === "operations" || section === "inbox") return "overview";
  if (section === "discussions") return "reviews";
  if (section === "task" || section === "create-task" || section === "evaluations") return "work";
  if (section === "document") return "documents";
  if (isOldConversation(route)) return null;
  if (section === "sessions") return route.session ? null : "arrangement";
  return section;
}

/** Whether the inner rail lists the agent directory: on 统筹安排 and on an agent's conversation. The other team pages list their own objects. */
export function listsAgents(route: Pick<Route, "section" | "session">): boolean {
  return route.section === "sessions" || route.section === "arrangement" || isOldConversation(route);
}

/**
 * The right column's width as drawn for the page on screen, until the reader drags it (audit 〇-2): 统筹安排 300 (TeamE), an agent's
 * page 340 (AgentE), every other page 320 (WorkE).
 */
export function panelInitialWidth(route: Pick<Route, "section" | "session">): number {
  if (isArrangement(route)) return 300;
  if (route.section === "sessions" || isOldConversation(route)) return 340;
  return 320;
}

/** The address a space opens by default: the project lands on 今天; 工作 opens 任务, 团队 统筹安排. */
export function spaceHome(projectId: string, space: Space): string {
  return href(projectId, space === "today" ? "overview" : space === "team" ? "arrangement" : "work");
}

type Store = Pick<Storage, "getItem" | "setItem">;
const memoryKey = (actorId: string, projectId: string, space: Space) => `evoloop:space:${actorId}:${projectId}:${space}`;

/**
 * Each space keeps its last address (object, filters, search, selected row, tab) so switching spaces comes back to the
 * same place. The shell calls this on every address change, quiet view-state rewrites included. An address that names
 * no page, and a page of the account menu, is not kept: the space reopens where the reader last was on one of its pages.
 */
export function rememberSpace(store: Store | null, actorId: string, projectId: string, route: Route, path: string): void {
  if (!route.projectId || route.projectId !== projectId || !path.startsWith(`/p/${projectId}/`)) return;
  const space = spaceOf(route);
  if (!space) return;
  try { store?.setItem(memoryKey(actorId, projectId, space), path); } catch { /* memory is a convenience */ }
}

/**
 * Where a space's link points. A saved address is used only if it still belongs to that space: the key
 * `evoloop:space:…:work` is the same one the earlier two-space shell wrote, which kept 总览, 职责, 运行与接入 and
 * 项目设置 under 工作. A tab reloaded onto this version must not send 工作 to another space's page.
 */
export function spaceHref(store: Store | null, actorId: string, projectId: string, space: Space): string {
  try {
    const saved = store?.getItem(memoryKey(actorId, projectId, space));
    // `/inbox` is part of 今天 now: a tab that saved it reopens 今天 itself, not the redirect to the list.
    if (saved?.startsWith(`/p/${projectId}/`) && spaceOf(parseRoute(saved)) === space && parseRoute(saved).section !== "inbox") return saved;
  } catch { /* fall back to the space's home */ }
  return spaceHome(projectId, space);
}

/** The first letter or digit of the project name ("【示例】工作台" → "示"), so brackets never become the mark. */
export function projectInitial(title: string): string {
  return (/[\p{L}\p{N}]/u.exec(title)?.[0] ?? "E").toUpperCase();
}
