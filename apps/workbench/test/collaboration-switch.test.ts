// 协作回执 takes a place only where the deployment has the external sync switched on (shared/collaborationSwitch.ts): the account menu's entry,
// the capability row in 项目设置 and the link from 结果未知的操作 follow the service's own judgment, never a guess.
import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectCapability, ProjectCapabilitiesView } from "@evoloop/contracts/project-configuration";
import { collaborationOffByService, collaborationSwitchIn, listedCapabilities } from "../src/shared/collaborationSwitch.ts";
import { accountMenuNavigation, listedEntries } from "../src/app/shell/spaces.ts";
import { capabilityRows } from "../src/features/settings/capabilityPresentation.ts";

const projectId = "00000000-0000-4000-8000-000000000001";
const capability = (overrides: Partial<ProjectCapability> & Pick<ProjectCapability, "key">): ProjectCapability =>
  ({ scope: "project", readAt: "start", state: "configured", reason: null, pending: null, ...overrides });
const view = (items: ProjectCapability[]): ProjectCapabilitiesView => ({ projectId, status: "available", items });
const off = capability({ key: "feishu", state: "not_configured", reason: "feishu_disabled", callerGranted: false, callerReason: "caller_has_no_grant" });

test("the switch is the service's: off only when the whole service has it off, unknown when the service cannot say", () => {
  assert.equal(collaborationSwitchIn(view([capability({ key: "runtime" }), off])), "off");
  assert.equal(collaborationSwitchIn(view([capability({ key: "feishu" })])), "on");
  assert.equal(collaborationSwitchIn(view([capability({ key: "feishu", state: "not_configured", reason: "no_project_grant" as ProjectCapability["reason"] })])), "on",
    "on for the service, not yet configured for this project: the page and its row stay, as before");
  assert.equal(collaborationSwitchIn(view([capability({ key: "feishu", state: "unknown", reason: "configuration_unreadable" })])), "on", "a row that cannot be judged is still shown");
  assert.equal(collaborationSwitchIn(view([capability({ key: "runtime" })])), "off", "a service that does not list it has nothing to open");
  assert.equal(collaborationSwitchIn({ projectId, status: "unavailable", reason: "configuration_unreadable" } as ProjectCapabilitiesView), "unknown");
  assert.equal(collaborationOffByService(capability({ key: "scheduling", state: "not_configured", reason: "feishu_disabled" })), false, "only the sync's own row");
});

test("the capability list leaves the sync's row out only where the whole service has it off", () => {
  const items = [capability({ key: "runtime" }), off, capability({ key: "wechat" })];
  assert.deepEqual(capabilityRows(listedCapabilities(items)).map(row => row.label), ["受管智能体运行", "微信连接"]);
  assert.ok(!JSON.stringify(capabilityRows(listedCapabilities(items))).includes("飞书"), "nothing on the page names it");
  const on = [capability({ key: "runtime" }), capability({ key: "feishu" })];
  assert.deepEqual(capabilityRows(listedCapabilities(on)).map(row => row.label), ["受管智能体运行", "飞书连接"], "switched on: the row is there as before");
});

test("the account menu lists 协作回执 only when the deployment has it, not merely because the reader is on its address", () => {
  const labels = (present: ReadonlySet<"collaboration"> | undefined) => listedEntries(accountMenuNavigation, present, null).map(item => item.label);
  assert.deepEqual(labels(new Set()), ["项目设置", "运行与接入", "微信连接"]);
  assert.deepEqual(labels(undefined), ["项目设置", "运行与接入", "微信连接"], "a read that has not finished lists nothing extra");
  assert.deepEqual(labels(new Set(["collaboration"])), ["项目设置", "运行与接入", "微信连接", "协作回执"]);
});
