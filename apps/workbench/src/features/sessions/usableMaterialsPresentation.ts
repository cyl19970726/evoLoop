// 它能用的资料 (the 资料库 tab, tools/design-canvas AgentE): what this agent may use, as rows. Only what the page truly reads:
// the duty's description with its version (the duties read), and what the duty's runtime loads now (roleClient().runtime):
// its selected skills, enabled plugins and MCP servers. The drawing's "recently read files" has no source the page reads,
// so there is no such row. Pure functions, tested in session-usable-materials.test.ts.
import type { RoleRuntimeView } from "@evoloop/contracts/role-skills";

export interface MaterialRow { key: string; kind: "skill" | "plugin" | "mcp"; name: string; detail: string | null; end: string }

const sourceLabel: Record<string, string> = { evoloop: "业务技能", project: "项目技能", personal: "个人技能", builtin: "内置技能" };

/** The rows the runtime view gives, in its order: loaded skills first, then enabled plugins, then MCP servers. */
export function runtimeMaterials(view: Pick<RoleRuntimeView, "skills" | "plugins" | "mcpServers">): MaterialRow[] {
  return [
    ...view.skills.filter(skill => skill.selected).map(skill => ({ key: `skill:${skill.source}:${skill.name}`, kind: "skill" as const, name: skill.name,
      detail: skill.description?.trim() || null, end: sourceLabel[skill.source] ?? "技能" })),
    ...view.plugins.filter(plugin => plugin.enabled).map(plugin => ({ key: `plugin:${plugin.name}`, kind: "plugin" as const, name: plugin.name, detail: null, end: "插件" })),
    ...view.mcpServers.map(server => ({ key: `mcp:${server.name}`, kind: "mcp" as const, name: server.name, detail: null, end: "MCP" })),
  ];
}

/** The end of the duty's row: its version once read, else why it is not there (never a made-up 当前版). */
export function dutyVersionText(duty: { status: "loading" } | { status: "failed" } | { status: "ready"; role: { version: number } | null; stale?: boolean }): string {
  if (duty.status === "loading") return "版本读取中";
  if (duty.status === "failed") return "版本未读到";
  if (!duty.role) return "职责记录未找到";
  return `第 ${duty.role.version} 版${duty.stale ? " · 上次读回" : ""}`;
}
