// 它能用的资料 on the agent's 资料库 tab: rows only from what the runtime view and the duty read say (usableMaterialsPresentation).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RoleRuntimeView } from "@evoloop/contracts/role-skills";
import { dutyVersionText, runtimeMaterials } from "../src/features/sessions/usableMaterialsPresentation";

const skill = (name: string, source: "evoloop" | "project" | "personal" | "builtin", selected: boolean, description: string | null = null) =>
  ({ name, source, selected, reason: selected ? "switch" : "switch_off", description, location: null, contentHash: null, delivery: selected ? "native" : "none" }) as RoleRuntimeView["skills"][number];

test("the runtime's loaded skills, enabled plugins and MCP servers become rows in that order; what is not loaded is not listed", () => {
  const rows = runtimeMaterials({
    skills: [skill("evoloop-workflow", "evoloop", true, "业务流程"), skill("frontend-design", "project", true), skill("unused", "personal", false)],
    plugins: [{ name: "github", enabled: true }, { name: "off", enabled: false }], mcpServers: [{ name: "docs", auth: null }],
  });
  assert.deepEqual(rows.map(row => [row.kind, row.name, row.end]), [["skill", "evoloop-workflow", "业务技能"], ["skill", "frontend-design", "项目技能"], ["plugin", "github", "插件"], ["mcp", "docs", "MCP"]]);
  assert.equal(rows[0]!.detail, "业务流程");
  assert.deepEqual(runtimeMaterials({ skills: [], plugins: [], mcpServers: [] }), [], "nothing loaded is no row, never a made-up one");
});

test("the duty row's version is the read version, or why it is not there", () => {
  assert.equal(dutyVersionText({ status: "ready", role: { version: 3 } }), "第 3 版");
  assert.equal(dutyVersionText({ status: "ready", role: { version: 3 }, stale: true }), "第 3 版 · 上次读回");
  assert.equal(dutyVersionText({ status: "loading" }), "版本读取中");
  assert.equal(dutyVersionText({ status: "failed" }), "版本未读到");
  assert.equal(dutyVersionText({ status: "ready", role: null }), "职责记录未找到");
});
