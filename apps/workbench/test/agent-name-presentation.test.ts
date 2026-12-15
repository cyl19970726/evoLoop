// An agent's name without the identifier the service puts into a generated title (shared/agentNamePresentation), how
// same-named agents are told apart, and the 设置展示信息 form that must not register the generic name.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import { agentDisplayName, agentNameCollisions, agentNameHint, agentNameIsGenerated, agentShortId } from "../src/shared/agentNamePresentation";
import { mentionCandidates } from "../src/features/sessions/composerPresentation";
import { sessionProfileCommand, sessionProfileFields } from "../src/features/sessions/sessionProfilePresentation";

const roles = [{ title: "功能开发" }];
const time = (iso: string) => `T(${iso.slice(11, 16)})`;
// As the service gives an unregistered external agent: no lastProgressAt, its connection record's time in metadata.
const external = (id: string, observed: string | null = "2026-11-10T01:30:00.000Z") => ({
  key: `external:${id}-0000-4000-8000-000000000001`, title: `功能开发 · 外部 ${id}`, kind: "external" as const, profile: null, roles,
  lastProgressAt: null, metadata: { sourceObservedAt: observed } });

test("a generated external title is said as role and kind; its eight-character identifier is gone", () => {
  assert.equal(agentDisplayName(external("0aba35cb")), "功能开发 · 外部接入的智能体");
  assert.equal(agentNameIsGenerated(external("0aba35cb")), true);
  assert.equal(agentDisplayName({ ...external("0aba35cb"), title: "外部会话 · 外部 0aba35cb", roles: [] }), "外部接入的智能体", "no role title: the kind alone");
  assert.equal(agentDisplayName({ ...external("0aba35cb"), title: "外部会话 · 外部 0aba35cb" }), "功能开发 · 外部接入的智能体",
    "the role comes from the agent's roles when the title has none");
  assert.doesNotMatch(agentDisplayName(external("0aba35cb")), /[0-9a-f]{8}/);
  // The old form default saved the generated title back as a registered name; it is still a generated name.
  const savedBack = { ...external("0aba35cb"), profile: { displayName: "功能开发 · 外部 0aba35cb" } };
  assert.equal(agentNameIsGenerated(savedBack), true);
  assert.equal(agentDisplayName(savedBack), "功能开发 · 外部接入的智能体");
});

test("a registered name and an ordinary title are kept as written", () => {
  assert.equal(agentDisplayName({ ...external("0aba35cb"), profile: { displayName: "前端评审" } }), "前端评审");
  assert.equal(agentNameIsGenerated({ title: "x", kind: "external", profile: { displayName: "前端评审" }, roles }), false);
  assert.equal(agentDisplayName({ title: "测试 Session", kind: "owned", profile: null, roles }), "测试 Session");
  assert.equal(agentDisplayName({ title: "外部会话", kind: "external", profile: null, roles: [] }), "外部会话", "only the service's own generated format counts as generated");
  assert.equal(agentDisplayName({ title: "功能开发", kind: "owned", profile: null, roles }), "功能开发");
});

test("a project-run agent whose title is its role identifier is named by role and kind", () => {
  const owned = { title: "95000007-0000-4000-8000-000000000007", kind: "owned" as const, profile: null, roles };
  assert.equal(agentDisplayName(owned), "功能开发 · 受管智能体");
  assert.equal(agentDisplayName({ ...owned, roles: [] }), "受管智能体");
});

test("what the service records tells agents of a generated name apart; the hint never invents an activity", () => {
  assert.equal(agentNameHint(external("0aba35cb"), time), "接入更新于 T(01:30)", "an external agent: when its connection record was written");
  assert.equal(agentNameHint(external("0aba35cb", null), time), "接入时间未记录");
  const owned = { key: "owned:95000007-0000-4000-8000-000000000007", title: "95000007-0000-4000-8000-000000000007", kind: "owned" as const, profile: null, roles };
  assert.equal(agentNameHint({ ...owned, lastProgressAt: "2026-11-10T02:00:00.000Z" }, time), "最近活动 T(02:00)");
  assert.equal(agentNameHint({ ...owned, lastProgressAt: null }, time), "最近活动未记录");
  assert.equal(agentNameHint({ ...external("0aba35cb"), profile: { displayName: "前端评审" } }, time), null, "a registered name needs no hint");
});

test("two external agents of one role are told apart by their short identifier, in lists and in the @ menu", () => {
  const a = external("0aba35cb"), b = external("7f3e0c11"), other = { ...external("11112222"), title: "架构 · 外部 11112222", roles: [{ title: "架构" }] };
  assert.equal(agentDisplayName(a), agentDisplayName(b), "their shown names are the same");
  const collisions = agentNameCollisions([a, b, other]);
  assert.deepEqual([...collisions.entries()], [[a.key, "0aba35cb"], [b.key, "7f3e0c11"]], "only the colliding ones carry a short identifier");
  assert.equal(agentShortId(a), "0aba35cb");
  const self = { ...external("99998888"), title: "前端 · 外部 99998888", roles: [{ title: "前端" }] };
  const offered = mentionCandidates([self, a, b, other], self.key);
  assert.deepEqual(offered.map(entry => entry.name), ["功能开发 · 外部接入的智能体（标识 0aba35cb）", "功能开发 · 外部接入的智能体（标识 7f3e0c11）", "架构 · 外部接入的智能体"]);
  assert.equal(new Set(offered.map(entry => entry.name)).size, offered.length, "no two @ entries share a name, so the copy goes to the one picked");
});

test("设置展示信息 shows the service's name as the starting point but refuses to register it as it stands (#295 item 2)", () => {
  const snapshot = { session: { ...external("0aba35cb"), target: { kind: "external", linkId: "0aba35cb-0000-4000-8000-000000000001" }, membership: "unclassified" } } as unknown as SessionSnapshot;
  const fields = sessionProfileFields(snapshot);
  const values = Object.fromEntries(fields.map(field => [field.name, field.value ?? ""]));
  assert.equal(values.displayName, "功能开发 · 外部 0aba35cb", "the form starts from the service's title, not the page's generic name");
  assert.match(String(fields.find(field => field.name === "displayName")?.hint), /还没有登记名称.*短标识/, "and says it is not yet a registered name");
  // Saved as it stands, the generated title (with its short identifier) would become the registered name: refused before sending.
  assert.throws(() => sessionProfileCommand(snapshot, { ...values, membership: "current", reason: "归入当前团队" }), /还没有给这个智能体起名/);
  assert.throws(() => sessionProfileCommand(snapshot, { ...values, displayName: "  功能开发 · 外部 0aba35cb  ", membership: "current", reason: "x" }), /还没有给这个智能体起名/, "whitespace around it changes nothing");
  // A name the person wrote is registered as written.
  const command = sessionProfileCommand(snapshot, { ...values, displayName: "前端评审", membership: "current", reason: "归入当前团队" });
  assert.equal(command.displayName, "前端评审");
  assert.equal(command.membership, "current");
  assert.deepEqual(command.target, { kind: "external", linkId: "0aba35cb-0000-4000-8000-000000000001" });
  const registered = { session: { ...(snapshot.session as object), profile: { displayName: "前端评审", membership: "current", tenure: "resident", version: 3, purpose: "", target: { kind: "external", linkId: "x" } } } } as unknown as SessionSnapshot;
  assert.equal(Object.fromEntries(sessionProfileFields(registered).map(field => [field.name, field.value]))["displayName"], "前端评审");
  assert.equal(sessionProfileCommand(registered, { displayName: "前端评审", membership: "current" }).expectedVersion, 3);
  assert.equal(Object.hasOwn(Object.fromEntries(sessionProfileFields(registered).map(field => [field.name, field.hint])), "displayName") && sessionProfileFields(registered)[0]!.hint, undefined, "a registered name carries no such hint");
  // A registered agent keeps saving its own name (even if it happens to equal the service title).
  assert.equal(sessionProfileCommand({ session: { ...(registered.session as object), title: "前端评审" } } as unknown as SessionSnapshot, { displayName: "前端评审", membership: "current" }).displayName, "前端评审");
});

test("an unnamed project-run seat is named by its number within its duty, never by its runtime or an identifier", async () => {
  const { agentDisplayName, agentRuntimeLabel, rememberSeats, clearSeats } = await import("../src/shared/agentNamePresentation.ts");
  clearSeats();
  const owned = (key: string, provider: "codex" | "claude", model: string | null, displayName: string | null = null) => ({
    key, kind: "owned" as const, title: "功能开发", profile: displayName ? { displayName } : null, runtime: { provider, model }, roles: [{ id: "dev", title: "功能开发" }], membership: "current" });
  const named = owned("owned:00000000-0000-4000-8000-000000000009", "codex", null, "功能开发 · 验收");
  const later = owned("owned:817f61f5-0000-4000-8000-000000000003", "codex", null), earlier = owned("owned:1c2059d3-0000-4000-8000-000000000002", "claude", "sonnet");
  // Before any directory read: the duty's title alone, no runtime and no identifier.
  assert.equal(agentDisplayName(earlier), "功能开发");
  rememberSeats([named, later, earlier]);
  assert.equal(agentDisplayName(earlier), "功能开发 · 二号");
  assert.equal(agentDisplayName(later), "功能开发 · 三号");
  assert.equal(agentDisplayName(named), "功能开发 · 验收", "a registered name is used as written");
  assert.equal(agentRuntimeLabel(earlier), "Claude · sonnet");
  assert.equal(agentRuntimeLabel(later), "Codex · 默认模型", "no configured model is said as the default, not left blank");
  // A duty with a single unnamed seat keeps its title alone.
  const lone = { key: "owned:44444444-0000-4000-8000-000000000004", kind: "owned" as const, title: "分工", roles: [{ id: "staff", title: "分工" }], membership: "current", runtime: { provider: "codex" as const, model: null } };
  rememberSeats([lone]);
  assert.equal(agentDisplayName(lone), "分工");
  assert.equal(agentRuntimeLabel({}), null);
  assert.equal(agentDisplayName({ key: "external:5", kind: "external", title: "功能开发 · 外部 0aba35cb", runtime: null }), "功能开发 · 外部接入的智能体");
  clearSeats();
});
