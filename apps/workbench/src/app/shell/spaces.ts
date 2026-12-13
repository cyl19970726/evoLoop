// Where the reader is: the space (outer rail), the section (inner rail) and the page. Pure, so the rails, the
// mobile tab bar and the tests agree. Labels follow docs/frontend/principles.md (界面用语): Session → 智能体.
// The three spaces are DEC-057 (docs/frontend/core-layout-design.md): 今天, 工作, 团队.
import type { IconName } from "@evoloop/ui";
import { href, parseRoute, type Route, type Section } from "../../shared/routes";

export type Space = "today" | "work" | "team";
/** The outer rail and the narrow tab bar, in order. */
export const spaces: readonly Space[] = ["today", "work", "team"];
export const spaceLabels: Record<Space, string> = { today: "今天", work: "工作", team: "团队" };
/** The sidebar's width as drawn on the canvas (boards 外壳): 248 with the names, 64 with the icons alone. Tokens --sidebar-width and --sidebar-width-collapsed. */
export const sidebarWidths = { shown: 248, hidden: 64 } as const;

export interface NavItem {
  section: Section; label: string;
  /** The entry's icon in the inner rail (the design drawing's set, packages/ui Icon). */
  icon?: IconName;
  /** Listed only while the project has something there (records, or a configured backend); the page the reader is on stays listed. */
  optional?: true;
}

/**
 * 今天: the day's page and 目标与里程碑 (the canvas board 外壳: the owner's first question, where the project is going, has its own entry).
 * 结果未知的操作 (`/operations`) takes no place of its own and is reached from its row on 今天. `/inbox` opens the list on 今天.
 */
export const todayNavigation: readonly NavItem[] = [
  { section: "overview", label: "今天", icon: "today" },
  { section: "journey", label: "目标与里程碑", icon: "flag" },
];

/** 工作: 任务, 文档, 团队, 日程 (the canvas board ShellTeam); 知识空间 joins after 文档 once the project has a knowledge backend. */
export const workNavigation: readonly NavItem[] = [
  { section: "work", label: "任务", icon: "work" },
  { section: "documents", label: "文档", icon: "document" },
  { section: "knowledge", label: "知识空间", icon: "library", optional: true },
  { section: "team", label: "团队", icon: "team" },
  { section: "schedules", label: "日程", icon: "calendar" },
];

/**
 * 团队 is one page (`/team`) since the team-page drawing of 2026-12-11: 统筹安排, 职责 and 复盘 are no entries of their own. A duty's trial page
 * (`/roles?role=`), an agent's conversation and 分工讨论 are opened from it and highlight it; 复盘 is a kind of document, under 文档.
 */
export const teamNavigation: readonly NavItem[] = [workNavigation.find(item => item.section === "team")!];

export const spaceNavigation: Record<Space, readonly NavItem[]> = { today: todayNavigation, work: workNavigation, team: teamNavigation };

/** The sidebar's groups in order: six entries in two groups, a hairline between them and no heading (ShellTeam). */
export const navigationGroups: readonly { space: Space; heading: string | null; items: readonly NavItem[] }[] = [
  { space: "today", heading: null, items: todayNavigation },
  { space: "work", heading: null, items: workNavigation },
];

/**
 * The pages the account (设置) menu opens, in its order. What the platform maintains takes no place in a space.
 * 协作回执 is listed only where the deployment has the external sync switched on (shared/collaborationSwitch.ts).
 */
export const accountMenuNavigation: readonly NavItem[] = [
  { section: "settings", label: "项目设置" },
  { section: "runtime", label: "运行与接入" },
  { section: "connectors", label: "微信连接" },
  { section: "collaboration", label: "协作回执", optional: true },
];

/** The entries to list: optional ones only when the project has records or a configured backend there, or the reader is on that page. */
export function listedEntries(items: readonly NavItem[], present: ReadonlySet<Section> | undefined, current: Section | null): readonly NavItem[] {
  return items.filter(item => !item.optional || present?.has(item.section) || current === item.section);
}

/** The page each section shows in the header and the browser title. */
export const sectionLabels: Record<Section, string> = {
  overview: "今天", work: "任务", team: "团队", groups: "群名册", "create-task": "新建任务", inbox: "今天", task: "任务", documents: "文档",
  document: "文档", knowledge: "知识空间", sessions: "智能体", journey: "目标与里程碑", discussions: "分工讨论", reviews: "组织复盘",
  collaboration: "协作回执", runtime: "运行与接入", arrangement: "统筹安排", schedules: "日程", roles: "职责", repository: "仓库规范",
  operations: "结果未知的操作", evaluations: "评价与后果", settings: "项目设置", connectors: "微信连接", go: "跳到", "not-found": "找不到页面",
};

/** `/sessions` with no agent selected, and `/arrangement`, open 团队 (shared/routes.ts redirects them before a page opens). */
const isArrangement = (route: Pick<Route, "section" | "session">) => route.section === "arrangement" || route.section === "sessions" && !route.session;
/** `/runtime?session=owned:…` is an old conversation link (redirected to /sessions); `?session={uuid}` is 运行与接入. */
const isOldConversation = (route: Pick<Route, "section" | "session">) => route.section === "runtime" && !!route.session?.includes(":");

/** What the narrow top bar and the browser title call the page. */
export function pageLabel(route: Pick<Route, "section" | "session">): string {
  return isArrangement(route) ? sectionLabels.team : isOldConversation(route) ? sectionLabels.sessions : sectionLabels[route.section];
}

const todaySections: readonly Section[] = ["overview", "journey", "inbox", "operations"];
const workSections: readonly Section[] = ["work", "task", "create-task", "evaluations", "documents", "document", "knowledge", "schedules", "reviews"];
const teamSections: readonly Section[] = ["team", "groups", "sessions", "arrangement", "roles", "discussions"];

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
 * 团队 its old addresses and a duty's page; 复盘's old address highlights 文档; 结果未知的操作 highlights 今天, from whose row it is opened; 目标与里程碑 highlights its own entry;
 * 分工讨论 highlights 团队. An agent's conversation highlights the agent's own row in the directory, so no entry.
 */
export function entryOf(route: Pick<Route, "section" | "session">): Section | null {
  const { section } = route;
  if (section === "operations" || section === "inbox") return "overview";
  if (section === "discussions" || section === "roles" || section === "arrangement" || section === "groups") return "team";
  if (section === "reviews") return "documents";
  if (section === "task" || section === "create-task" || section === "evaluations") return "work";
  if (section === "document") return "documents";
  if (isOldConversation(route)) return null;
  if (section === "sessions") return route.session ? null : "team";
  return section;
}

/** Whether the inner rail lists the agent directory: on an agent's conversation. 团队 lists its people by duty (TeamRail). */
export function listsAgents(route: Pick<Route, "section" | "session">): boolean {
  return route.section === "sessions" && !!route.session || isOldConversation(route);
}

/** The address a space opens by default: the project lands on 今天; 工作 opens 任务, 团队 统筹安排. */
export function spaceHome(projectId: string, space: Space): string {
  return href(projectId, space === "today" ? "overview" : space === "team" ? "team" : "work");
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

// The entries whose page is a list the reader shapes (a filter, a search, a selected row). 今天, 目标与里程碑 and 团队 always open as themselves.
const listEntries: readonly Section[] = ["work", "documents", "knowledge", "schedules"];
const entryKey = (actorId: string, projectId: string, entry: Section) => `evoloop:entry:${actorId}:${projectId}:${entry}`;

/**
 * Each list entry of the sidebar keeps its own page's last address, so leaving for another page and coming back by the entry finds the list
 * as the reader left it (M5). Only the list's own address is kept: an object opened from it (a task, a document) is not where the entry leads.
 */
export function rememberEntry(store: Store | null, actorId: string, projectId: string, route: Route, path: string): void {
  if (!route.projectId || route.projectId !== projectId || !path.startsWith(`/p/${projectId}/`) || !listEntries.includes(route.section)) return;
  try { store?.setItem(entryKey(actorId, projectId, route.section), path); } catch { /* memory is a convenience */ }
}

/** Where an entry of the sidebar points: the list as the reader left it, else the page's plain address. */
export function entryHref(store: Store | null, actorId: string, projectId: string, entry: Section): string {
  try {
    const saved = listEntries.includes(entry) ? store?.getItem(entryKey(actorId, projectId, entry)) : null;
    if (saved?.startsWith(`/p/${projectId}/`) && parseRoute(saved).section === entry) return saved;
  } catch { /* fall back to the plain address */ }
  return href(projectId, entry);
}

/** The first letter or digit of the project name ("【示例】工作台" → "示"), so brackets never become the mark. */
export function projectInitial(title: string): string {
  return (/[\p{L}\p{N}]/u.exec(title)?.[0] ?? "E").toUpperCase();
}

/**
 * What an entry says after its name. `wait`: things waiting for the reader (amber). `total`: a quiet figure. `hint`: a few words in the waiting
 * colour. `stop`: the team is stopped (red). `label` is the whole sentence, for the hover hint and a screen reader.
 */
export type EntryMeta = { kind: "wait" | "total" | "quiet" | "hint" | "stop"; text: string; label: string };

/** What waits on 今天, as the entry writes it: nothing for 0, 待核对 as a question mark. */
export function waitingMeta(count: number | null): EntryMeta | null {
  if (count === 0) return null;
  return count === null ? { kind: "wait", text: "?", label: "等你处理的数目待核对" } : { kind: "wait", text: count > 99 ? "99+" : String(count), label: `${count} 件等你处理` };
}
