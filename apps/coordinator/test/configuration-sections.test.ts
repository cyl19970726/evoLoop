// One mistake in the private configuration stops its own section and no other, and is told by the section's name (src/configuration-sections.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findReaderProblems, improvementSenderProblems, improvementSettings, loadIntegrations, templatesAtStart } from "../src/configuration.js";
import { againstIdentities, configurationReport, ConfigurationSectionClosed, orWithout, whatStands } from "../src/configuration-sections.js";
import { GroupSigners } from "../src/numbers/access.js";
import { buildServer } from "../src/server.js";
import { nominatorClass, senderClassesFrom } from "../src/session-messages/sender.js";
import type { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { closes, keepsRuntime, readSection, refused } from "./configuration-sections-fixture.js";

const directory = await realpath(await mkdtemp(join(tmpdir(), "evoloop-sections-")));
after(() => rm(directory, { recursive: true, force: true }));
const projectId = randomUUID(), roleId = randomUUID(), sessionId = randomUUID(), templateId = randomUUID();
const grant = { projectId, actorId: "worker", roleId, authorizationScope: "team", cwd: directory, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const };
const template = { id: templateId, revision: 1, projectId, goalId: randomUUID(), loopId: randomUUID(), existingRoleIds: [roleId], cognitionRoleIds: [], newRoleAllocation: null,
  firstTaskId: randomUUID(), actorId: "worker", authorizationScopeId: "trial", decisionActorIds: ["cognition"], allowedChoices: ["temporary-assignment"], cwd: directory, model: "gpt-6-sol",
  sandbox: "read-only", networkAccess: false, approvalPolicy: "on-request", expiresAtUtc: "2099-01-01T00:00:00.000Z" };
/** Every section, each with something in it. */
const right = () => ({
  sessionStallMinutes: 25,
  directInputs: { enabled: true, grants: [] },
  repositories: [{ projectId, repositoryId: "app", root: directory, allowedPaths: ["docs/"] }],
  feishu: { enabled: true, appId: "app", appSecret: "s", appToken: "t", tableId: "table", fields: { entityId: "e", localVersion: "v", operationId: "o", title: "t", status: "s" },
    grants: [{ projectId, actorId: "worker", scope: "project" }] },
  knowledge: { enabled: true, baseUrl: "http://127.0.0.1:1933", manifestRoot: directory, maintainerId: "keeper", projectIds: [projectId] },
  projectOwners: [{ projectId, actorId: "owner" }],
  scheduling: { enabled: true, grants: [{ projectId, actorId: "worker", scopeId: "daily", roleId }] },
  residentQueue: { enabled: true, roleActors: [{ projectId, roleId, actorId: "worker" }] },
  sessionMessages: { enabled: true, grants: [{ projectId, sessionId, senderActorId: "lead", receiverActorId: "worker", receiverRoleId: roleId, cwd: directory, enabled: true }] },
  messageConnectors: { enabled: true, gateway: { executable: "/opt/gateway", configPath: "/opt/gateway.json" } },
  alerts: { enabled: true, stallMinutes: 45, outlet: { kind: "command", argv: ["/usr/local/bin/notify"] } },
  staffing: { enabled: true, projectIds: [projectId] },
  methodResultReviewers: [{ projectId, actorId: "owner" }],
  improvementTasks: [{ projectId }],
  numbers: [{ projectId, readerActorIds: ["reader"] }],
  workRules: [{ projectId, name: "method-sample", documentId: roleId, members: "all", asks: "leader" }],
  automaticAcceptance: [{ projectId, sessionId, recipient: "worker", sender: "acceptance" }],
  flowCheckSenders: [{ projectId, sender: "flow" }],
  leaderResultNotices: { enabled: true, targets: [{ projectId, sessionId, receiverRoleId: roleId, receiverActorId: "lead", senderActorId: "notifier" }] },
  runtime: { enabled: true, protocolVersion: "0.170.0", nativeUserInput: true, nativeUserInputRoles: [{ projectId, roleId }],
    materialCli: [{ projectId, sessionId, sessionActorId: "worker", cliActorId: "worker", command: "/opt/evoloop" }],
    dailyBudget: { enabled: true, maxInputTokens: 1000 }, contextBudget: { enabled: true, maxInputTokens: 100 },
    browserRead: { scopePath: "/opt/scope.json", playwrightModulePath: "/opt/playwright" }, delegationTemplates: [template], grants: [grant] },
  orchestration: { enabled: false, controllerActorId: "controller", workerRoot: "/opt/workers" },
});
type File = Record<string, any>;
const file = () => join(directory, `${randomUUID()}.json`);
const put = (path: string, content: unknown) => writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
/** The right file with one thing changed, `path` by its keys. */
const changed = (path: string, value: unknown): File => {
  const whole = right() as File, keys = path.split("."), last = keys.pop()!;
  (keys.reduce((at, key) => at[key], whole) as File)[last] = value;
  return whole;
};
const load = async (content: unknown, options: { allowedRoots?: readonly string[] | null } = { allowedRoots: null }) => { const path = file(); await put(path, content); return loadIntegrations(path, options); };
const CLOSED = ["directInputs", "repositories", "feishu", "knowledge", "scheduling", "residentQueue", "sessionMessages", "messageConnectors", "methodResultReviewers", "improvementTasks", "numbers", "workRules", "automaticAcceptance",
  "flowCheckSenders", "leaderResultNotices", "runtime.browserRead", "runtime.delegationTemplates", "runtime.grants"];
const READ = [...CLOSED, "sessionStallMinutes", "alerts", "staffing", "projectOwners", "orchestration", "runtime.materialCli", "runtime.dailyBudget", "runtime.contextBudget", "runtime.nativeUserInputRoles"];

test("nothing is wrong: every section is there, and nothing is told", async () => {
  const loaded = await load(right());
  assert.deepEqual(loaded.problems, []);
  for (const section of READ) assert.ok(readSection(loaded, section) !== undefined, section);
});

test("a mistake in a section that says who may do what closes it, by its name, and leaves every other one as it was", async () => {
  const before = await load(right());
  for (const section of CLOSED) {
    // Of the wrong kind altogether, and one key too many beside what is right.
    const was = section.split(".").reduce((at: any, key) => at[key], right());
    for (const wrong of ["not this", Array.isArray(was) ? [...was, { extra: 1 }] : { ...was, extra: 1 }]) {
      const what = `${section}: ${JSON.stringify(wrong)}`, loaded = await closes(load(changed(section, wrong)), section, what);
      for (const same of READ) if (same !== section) assert.deepEqual(readSection(loaded, same), readSection(before, same), `${what}: ${same}`);
      assert.doesNotMatch(JSON.stringify(loaded.problems), new RegExp(directory), "no value of the file is told");
      // A copy and JSON go without it, and do not fail on it.
      assert.equal(section.split(".")[0]! in { ...loaded }, section.startsWith("runtime."), what); JSON.stringify(loaded);
    }
  }
});

test("what the file says beside the closed section is still in effect at the next read, and right again it is open again", async () => {
  const path = file(); await put(path, right()); await loadIntegrations(path);
  await put(path, { ...changed("sessionMessages", "not this"), flowCheckSenders: [{ projectId, sender: "another" }] });
  const loaded = await closes(loadIntegrations(path), "sessionMessages", "what it said before does not count");
  assert.equal(loaded.flowCheckSenders[0]!.sender, "another");
  await put(path, right());
  assert.equal((await loadIntegrations(path)).sessionMessages?.grants.length, 1);
});

test("with who may run closed, a right is not known, and is never answered as refused; what the project does not have is not asked for", async () => {
  const wrong = await closes(load(changed("runtime.grants", [grant, grant])), "runtime.grants");
  assert.throws(() => wrong.hasRuntimeGrant(grant), ConfigurationSectionClosed);
  await assert.rejects(wrong.allowedRuntimeCwd(projectId, "/elsewhere"), ConfigurationSectionClosed);
  assert.equal(await wrong.allowedRuntimeCwd(projectId, directory), true, "a template of its own names this directory");
  assert.equal((await wrong.getDelegationTemplate(projectId, templateId))?.template.id, templateId);
  const templates = await closes(load(changed("runtime.delegationTemplates", [template, template])), "runtime.delegationTemplates");
  assert.equal(templates.hasRuntimeGrant(grant), true);
  await assert.rejects(templates.getDelegationTemplate(projectId, templateId), ConfigurationSectionClosed);
  // Turned off, nobody may, as always: that much the file does say.
  const off = await closes(load({ ...right(), runtime: { ...right().runtime, enabled: false, grants: "not this" } }), "runtime.grants");
  assert.equal(off.hasRuntimeGrant(grant), false); assert.equal(await off.allowedRuntimeCwd(projectId, directory), false);
});

test("a service that runs offers no template while their section is wrong, and does not go on with the one from its start", async () => {
  const path = file(); await put(path, right());
  const start = await loadIntegrations(path, { allowedRoots: null }), get = templatesAtStart(whatStands(start), () => loadIntegrations(path, { allowedRoots: null }));
  assert.equal((await get(projectId, templateId))?.template.id, templateId);
  await put(path, changed("runtime.delegationTemplates", [{ ...template, revision: 0 }]));
  await assert.rejects(get(projectId, templateId), ConfigurationSectionClosed);
  await put(path, right()); assert.equal((await get(projectId, templateId))?.template.id, templateId);
});

test("numbers and switches go on as they last were right, and as not written when they never were", async () => {
  for (const [key, wrong] of [["sessionStallMinutes", 0], ["alerts", { ...right().alerts, stallMinutes: 0 }]] as const) {
    const path = file(); await put(path, right()); const before = await loadIntegrations(path);
    await put(path, changed(key, wrong));
    for (const _again of [1, 2]) {
      const loaded = await loadIntegrations(path);
      assert.deepEqual(loaded.problems.map(problem => [problem.section, problem.state]), [[key, "previous"]]);
      assert.deepEqual(loaded[key], before[key]);
    }
    const started = await load(changed(key, wrong));
    assert.deepEqual(started.problems.map(problem => [problem.section, problem.state]), [[key, "unset"]]);
    assert.deepEqual(started[key], key === "alerts" ? undefined : 10);
  }
});

test("alerts that were turned off, or whose address was being changed, go nowhere, whatever else is wrong", async () => {
  const outlet = { kind: "command", argv: ["not a path"] };
  for (const wrong of [{ enabled: false }, { ...right().alerts, enabled: false, stallMinutes: 0 }, { ...right().alerts, outlet }, { ...right().alerts, outlet: { kind: "command", argv: ["/usr/local/bin/another"] }, stallMinutes: 0 }, "not this"]) {
    const path = file(); await put(path, right()); await loadIntegrations(path); await put(path, changed("alerts", wrong));
    const loaded = await loadIntegrations(path);
    assert.deepEqual([loaded.alerts, loaded.problems.map(problem => [problem.section, problem.state])], [undefined, [["alerts", "unset"]]], JSON.stringify(wrong));
  }
});

test("the rest of `runtime` stays as it last was right, limits with it, while who may run is read as it is now; a service that starts with it is refused", async () => {
  for (const [key, wrong] of [["protocolVersion", "0.1"], ["reasoningSummary", "loud"], ["nativeUserInput", "yes"], ["nativeUserInputAnswerHours", 100], ["claude", { configRoot: "here" }],
    // Without the list a Role that asks its owner is told that nobody answers; a misspelt limit reads as none.
    ["nativeUserInputRoles", "not this"], ["dailyBudgetX", { enabled: true, maxInputTokens: 1 }]] as const) {
    const path = file(); await put(path, right()); const before = (await loadIntegrations(path)).runtime;
    await put(path, changed(`runtime.${key}`, wrong)); await keepsRuntime(path, before, key);
  }
  const path = file(); await put(path, right()); await loadIntegrations(path);
  const { dailyBudget: _limit, ...without } = right().runtime;
  await put(path, { ...right(), runtime: { ...without, dailyBudgte: { enabled: true, maxInputTokens: 1 }, grants: [] } });
  const loaded = await loadIntegrations(path);
  assert.equal(loaded.runtime?.dailyBudget?.maxInputTokens, 1000); assert.equal(loaded.hasRuntimeGrant(grant), false, "a right that was taken away is not given back");
  // The same for what was taken out of the file altogether, or it would come back with the mistake beside it.
  const { delegationTemplates: _templates, browserRead: _browser, ...fewer } = right().runtime;
  await put(path, { ...right(), runtime: { ...fewer, protocolVersion: "0.1" } });
  const taken = await loadIntegrations(path);
  assert.deepEqual([taken.problems.map(problem => problem.section), taken.runtime!.delegationTemplates, taken.runtime!.browserRead], [["runtime"], [], undefined]);
  // Who signs and what limits it are taken from the file as it is now where it says them rightly: only what it does not say is as it was.
  const [entry] = right().runtime.materialCli;
  await put(path, { ...right(), runtime: { ...right().runtime, reasoningSummary: "loud", materialCli: [{ ...entry, cliActorId: "another" }], dailyBudget: { enabled: true, maxInputTokens: 5 } } });
  const now = await loadIntegrations(path);
  assert.deepEqual(now.problems.map(problem => [problem.section, problem.state]), [["runtime", "previous"]]);
  assert.deepEqual([now.runtime!.materialCli.map(value => value.cliActorId), now.runtime!.dailyBudget!.maxInputTokens, now.runtime!.contextBudget!.maxInputTokens], [["another"], 5, 100]);
  await put(path, { ...right(), runtime: { ...right().runtime, enabled: false, protocolVersion: "0.1" } });
  assert.equal((await loadIntegrations(path)).runtime?.enabled, false, "turned off is off, whatever is wrong beside it");
  // Both at once: who may run is closed, the rest is as it was.
  await put(path, { ...right(), runtime: { ...right().runtime, protocolVersion: "0.1", grants: "not this" } });
  const both = await loadIntegrations(path);
  assert.deepEqual(both.problems.map(problem => [problem.section, problem.state]).sort(), [["runtime", "previous"], ["runtime.grants", "closed"]]);
  assert.throws(() => both.runtime!.grants, ConfigurationSectionClosed); assert.equal(both.runtime!.protocolVersion, "0.170.0");
});

test("where nothing written means no limit, the whole file is refused as before, also with a last good one", async () => {
  const path = file();
  for (const [key, wrong, section] of [["staffing", { enabled: "yes" }], ["orchestration", { enabled: true }], ["projectOwners", [{ projectId }]], ["runtime.materialCli", "not this"],
    ["runtime.dailyBudget", { enabled: true }], ["runtime.contextBudget", { enabled: 1 }], ["runtime.blockedVersions", ["not a version"]], ["runtime", "not this"]] as Array<[string, unknown, string?]>) {
    await put(path, right()); await loadIntegrations(path);
    await put(path, changed(key, wrong)); await assert.rejects(loadIntegrations(path), refused(section ?? key), key);
  }
  await put(path, { ...right(), sessionMesages: {} }); await assert.rejects(loadIntegrations(path), /^ConfigurationRefused: Invalid integration configuration/);
  for (const whole of ["{", "[]", "null", "7"]) { await put(path, whole); await assert.rejects(loadIntegrations(path), refused(), whole); }
  await assert.rejects(loadIntegrations(join(directory, "none.json")), refused());
});

test("a directory outside what the machine allowed closes the section that names it, and no other", async () => {
  const roots = [join(directory, "inside")];
  for (const [section, content] of [["runtime.grants", { runtime: { enabled: true, grants: [grant] } }], ["runtime.delegationTemplates", { runtime: { enabled: true, grants: [], delegationTemplates: [template] } }],
    ["repositories", { repositories: right().repositories }]] as const) {
    const loaded = await closes(load({ ...content, flowCheckSenders: right().flowCheckSenders }, { allowedRoots: roots }), section);
    assert.match(loaded.problems[0]!.detail, /outside the roots/); assert.equal(loaded.flowCheckSenders.length, 1);
  }
});

test("set up without the closed sections; for a reader that only does less, and for no other error", async () => {
  const wrong = await load({ ...changed("runtime.grants", "not this"), repositories: "not this", feishu: "not this" }), stands = whatStands(wrong);
  assert.deepEqual([stands.repositories, stands.feishu, stands.runtime!.grants, stands.team.runtime!.grants], [[], undefined, [], []]);
  assert.equal(stands.knowledge?.enabled, true); assert.equal(stands.runtime!.protocolVersion, "0.170.0");
  assert.throws(() => wrong.repositories, ConfigurationSectionClosed, "the configuration itself still refuses");
  assert.deepEqual(orWithout(() => wrong.repositories, []), []);
  assert.throws(() => orWithout(() => { throw new Error("another"); }, []), /another/);
});

test("who sent a message is told with less while a section is wrong; who may nominate is then not known, and is never answered as nobody", async () => {
  const identities = [{ actorId: "lead", projectIds: [projectId] }, { actorId: "worker", projectIds: [projectId] }], from = { projectId, actorId: "lead" };
  const good = await load(right());
  assert.deepEqual([senderClassesFrom(identities, good)(from).kind, nominatorClass(identities, good, projectId, "lead"), nominatorClass(identities, good, projectId, "worker")], ["leader", "leader", null]);
  for (const [section, kind] of [["leaderResultNotices", "unknown"], ["sessionMessages", "leader"]] as const) {
    const wrong = await closes(load(changed(section, "not this")), section);
    assert.equal(senderClassesFrom(identities, wrong)(from).kind, kind, section);
    assert.throws(() => nominatorClass(identities, wrong, projectId, "lead"), (error: unknown) => error instanceof ConfigurationSectionClosed && error.section === section, section);
  }
});

test("the report reads the file each time, names what is wrong and what waits for a restart, and logs a change once", async () => {
  const path = file(), lines: string[] = [];
  await put(path, { ...changed("repositories", [{ projectId, repositoryId: "app", root: "secret/place", allowedPaths: [] }]), alerts: { enabled: true } });
  const atStart = await loadIntegrations(path, { allowedRoots: null }), report = configurationReport(atStart.problems, () => loadIntegrations(path, { allowedRoots: null }), line => lines.push(line));
  const wrong = { state: "partly", sections: [{ section: "repositories", state: "closed" }, { section: "alerts", state: "unset" }] };
  const sorted = async () => { const { state, sections } = await report(); return { state, sections: sections.sort((a, b) => a.section < b.section ? 1 : -1) }; };
  assert.deepEqual(await sorted(), wrong); assert.deepEqual(await sorted(), wrong);
  assert.equal(lines.length, 1); assert.match(lines[0]!, /repositories closed.*repositories: 0\.root/); assert.doesNotMatch(lines[0]!, /secret/);
  await put(path, right());
  // Alerts are read each time, repositories at the start alone.
  assert.deepEqual(await report(), { state: "partly", sections: [{ section: "repositories", state: "restart" }] });
  await put(path, changed("staffing", { enabled: true, projectIds: [projectId], idleDays: "secret" }));
  assert.deepEqual(await report(), { state: "refused", sections: [{ section: "staffing", state: "wrong" }] });
  assert.match(lines.at(-1)!, /staffing wrong.*staffing\.idleDays/); assert.doesNotMatch(lines.at(-1)!, /secret/);
  await put(path, "{"); assert.deepEqual(await report(), { state: "refused", sections: [] });
  assert.equal(lines.length, 4);
  // Right at the start and wrong since: what is read only then is still in use, and /health does not call it closed; what is read each time is closed.
  const running = configurationReport([], () => loadIntegrations(path, { allowedRoots: null }), () => {});
  for (const section of CLOSED) {
    await put(path, changed(section, "not this"));
    assert.deepEqual((await running()).sections, [{ section, state: ["methodResultReviewers", "repositories", "feishu", "knowledge"].includes(section) ? "as_started" : "closed" }], section);
  }
  const fine = configurationReport([], () => loadIntegrations(path, { allowedRoots: null }), line => lines.push(line));
  await put(path, right()); assert.deepEqual(await fine(), { state: "ok", sections: [] }); assert.equal(lines.length, 4, "nothing to say");
});

test("whatever section is wrong, its reason holds nothing that changes by itself: asked again hours later, the log has its one line", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T00:00:00Z") });
  const path = file(), twice = { projectId, timeZone: "Asia/Shanghai" };
  const contents: Array<[string, unknown, (readonly string[])?]> = [...[...READ, "groupHarness"].map((section): [string, unknown] => [section, changed(section, "not this")]), ["directories outside the allowed roots", right(), [join(directory, "elsewhere")]], ["projectTimeZones", changed("projectTimeZones", [twice, twice, { projectId: randomUUID(), timeZone: "nowhere" }])],
    ["ownSessions", { ...changed("projectOwners", [{ projectId, actorId: "somebody" }]), ownSessions: { projects: [{ projectId, actorId: "lead", ownerActorId: "another", root: join(directory, "own"), repositories: [{ id: "app", name: "app", path: join(directory, "app"), defaultBranch: "main" }], models: [{ model: "m", name: "m", runtime: "codex", default: true }] }] } }],
    ["the whole file", "{"]];
  for (const [section, content, allowedRoots = null] of contents) {
    const lines: string[] = [], report = configurationReport([], () => loadIntegrations(path, { allowedRoots }), line => lines.push(line));
    await put(path, content);
    for (let asked = 0; asked < 5; asked++) { assert.notEqual((await report()).state, "ok", section); t.mock.timers.tick(3_661_001); }
    assert.equal(lines.length, 1, `${section}: ${lines.join("\n")}`);
  }
});

test("a request that needs a closed section is told which one, and /health names it without a login and stays 200", async () => {
  const wrong = await load(changed("sessionMessages", "not this")), token = "t".repeat(40);
  const app = await buildServer({ credentials: [{ token, actorId: "worker", projectIds: [projectId], permissions: ["task", "document", "session", "management"] }],
    configurationState: configurationReport(wrong.problems, async () => wrong, () => {}), service: new Proxy({}, { get: (_, name) => async () => { if (name === "getProject") void wrong.sessionMessages; return null; } }) as WorkflowService });
  try {
    const reply = await app.inject({ url: `/api/projects/${projectId}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(reply.statusCode, 503); assert.equal(reply.json().code, "CONFIGURATION_SECTION_CLOSED"); assert.match(reply.json().message, /sessionMessages/);
    const health = await app.inject({ url: "/health" });
    assert.equal(health.statusCode, 200); assert.deepEqual(health.json().configuration, { state: "partly", sections: [{ section: "sessionMessages", state: "closed" }] });
  } finally { await app.close(); }
});

test("workRules: each is written once, by its name and by its document; what is not said goes to everyone and is the user's to agree to", async () => {
  const one = { projectId, name: "method-sample", documentId: roleId };
  assert.deepEqual((await load({ workRules: [one] })).workRules, [{ ...one, members: "all", asks: "user" }]);
  assert.deepEqual((await load({})).workRules, []);
  await load({ workRules: [one, { ...one, projectId: randomUUID() }, { ...one, name: "method-other", documentId: randomUUID() }] }).then(loaded => assert.deepEqual(loaded.problems, []));
  for (const wrong of [[one, { ...one, documentId: randomUUID() }], [one, { ...one, name: "method-other" }], [{ ...one, name: "new" }], [{ ...one, name: "../etc" }], [{ ...one, members: [] }], [{ ...one, members: ["writer"] }], [{ ...one, asks: "anybody" }]])
    await closes(load(changed("workRules", wrong)), "workRules", JSON.stringify(wrong));
});

test("improvementTasks: a project that is not listed has nothing settled; a listed one says who its Leader and its user are, and in which zone its days are", async () => {
  const people = [{ actorId: "herald", projectIds: [projectId], permissions: ["task", "session"] }, { actorId: "mute", projectIds: [projectId], permissions: ["task"] },
    { actorId: "elsewhere", projectIds: [randomUUID()], permissions: ["task", "session"] }] as Principal[];
  assert.equal(improvementSettings(await load({}), projectId, people), null);
  assert.equal(improvementSettings(await load(right()), randomUUID(), people), null);
  assert.deepEqual(improvementSettings(await load(right()), projectId, people), { sender: null, everyMs: 86_400_000, leaderRoleId: roleId, owner: "owner", timeZone: "Asia/Shanghai" });
  assert.deepEqual(improvementSettings(await load({ improvementTasks: [{ projectId }], projectTimeZones: [{ projectId, timeZone: "Europe/Paris" }] }), projectId, people),
    { sender: null, everyMs: 86_400_000, leaderRoleId: null, owner: null, timeZone: "Europe/Paris" });
  const woken = improvementSettings(await load({ improvementTasks: [{ projectId, senderActorId: "herald", remindEveryMinutes: 5 }] }), projectId, people);
  assert.equal(woken?.sender, "herald"); assert.equal(woken?.everyMs, 300_000);
  assert.deepEqual(improvementSenderProblems(await load({ improvementTasks: [{ projectId, senderActorId: "herald" }] }), people), []);
  // Nobody of that name, or somebody who may not write: as if none were written, so the reminder every live use has goes on; and /health says so, without the name.
  for (const senderActorId of ["herold", "mute", "elsewhere"]) {
    const loaded = await load({ improvementTasks: [{ projectId, senderActorId }] });
    assert.equal(improvementSettings(loaded, projectId, people)?.sender, null, senderActorId);
    const problems = improvementSenderProblems(loaded, people), health = await configurationReport([], async () => ({ problems }), () => {})();
    assert.deepEqual(health, { state: "partly", sections: [{ section: "improvementTasks", state: "partly" }] }); assert.doesNotMatch(JSON.stringify(problems), new RegExp(senderActorId));
  }
  for (const remindEveryMinutes of [4, 7.5]) {
    const closed = await load(changed("improvementTasks", [{ projectId, remindEveryMinutes }]));
    assert.throws(() => improvementSettings(closed, projectId, people), /improvementTasks/, "shorter than a round, or no whole number");
  }
  const wrong = await load(changed("improvementTasks", [{ projectId }, { projectId }]));
  assert.throws(() => improvementSettings(wrong, projectId, people), /improvementTasks/, "wrong is not off: it is not known");
});

test("while the identity file cannot be read, what it last said counts: nothing is called right for it, the log says so once, and /health names the file when it lasts", async () => {
  let passed = 5_000; const tick = (ms: number) => { passed += ms; };
  const herald = [{ actorId: "herald", projectIds: [projectId], permissions: ["task", "session"] }] as Principal[], lines: string[] = [], log = (line: string) => { lines.push(line); };
  let senderActorId = "herold", read = async (): Promise<Principal[]> => herald;
  const identities = againstIdentities(() => read(), [] as Principal[], log, () => passed);
  const report = configurationReport([], async () => { const loaded = await load({ improvementTasks: [{ projectId, senderActorId }] }); return { problems: await identities(known => improvementSenderProblems(loaded, known)) }; }, log);
  const said = async () => { const { state, sections } = await report(); return [state, sections.map(one => `${one.section} ${one.state}`), lines.splice(0)]; };
  const away = (code?: string) => async () => { throw Object.assign(new Error("secret/place"), code ? { code } : {}); }, sender = "improvementTasks partly", file = "identityFile previous";
  const [state, sections, first] = await said(); assert.deepEqual([state, sections, first!.length], ["partly", [sender], 1]);
  read = away("ENOENT");
  assert.deepEqual(await said(), ["partly", [sender], ["身份文件没读到，先按上次的（ENOENT）。"]]);
  tick(59_999); assert.deepEqual(await said(), ["partly", [sender], []], "a moment: the log alone has it, and once");
  tick(1);
  const long = await said(); assert.deepEqual([long[0], long[1], long[2]!.length], ["partly", [sender, file], 1]); assert.match(String(long[2]), /identityFile: /); assert.doesNotMatch(String(long[2]), /secret/);
  tick(3_661_001); assert.deepEqual(await said(), ["partly", [sender, file], []], "hours later nothing new is said");
  // The name is right by what the file said last, not by what it said at the start; the file itself is still not read.
  senderActorId = "herald"; const alone = await said(); assert.deepEqual([alone[0], alone[1]], ["partly", [file]]);
  read = async () => herald; assert.deepEqual(await said(), ["ok", [], ["身份文件又读到了。", "Private configuration: every section is right again."]]);
  // Each time is counted from its own beginning.
  read = away(); assert.deepEqual(await said(), ["ok", [], ["身份文件没读到，先按上次的（Error）。"]]);
  tick(60_000); assert.deepEqual((await said()).slice(0, 2), ["partly", [file]]);
});

test("the clock of the machine is set back while the identity file cannot be read: the minute goes on, and nothing is right again", async t => {
  const date = t.mock.method(Date, "now"), passed = t.mock.method(performance, "now", () => 0), lines: string[] = [], log = (line: string) => { lines.push(line); };
  const identities = againstIdentities(async () => { throw new Error("away"); }, [] as Principal[], log), report = configurationReport([], async () => ({ problems: await identities(() => []) }), log);
  assert.equal((await report()).state, "ok");
  passed.mock.mockImplementation(() => 61_000); const named = { state: "partly", sections: [{ section: "identityFile", state: "previous" }] }; assert.deepEqual(await report(), named);
  date.mock.mockImplementation(() => 0); assert.deepEqual(await report(), named);
  assert.equal(lines.length, 2); assert.doesNotMatch(lines.join(), /right again/);
});

test("the identity file cannot be read from the first look on: what it said when the service started counts", async () => {
  const loaded = await load({ improvementTasks: [{ projectId, senderActorId: "herald" }] }), herald = [{ actorId: "herald", projectIds: [projectId], permissions: ["task", "session"] }] as Principal[];
  const problems = (atStart: Principal[]) => againstIdentities(async () => { throw new Error("away"); }, atStart, () => {})(known => improvementSenderProblems(loaded, known));
  assert.deepEqual([(await problems(herald)).length, (await problems([])).length], [0, 1]);
});

test("somebody named for 按词找 whom nobody can be, or who may not open a Session, is said by /health, without the name", async () => {
  const people = [{ actorId: "reviewer", projectIds: [projectId], permissions: ["session"] }, { actorId: "mute", projectIds: [projectId], permissions: ["task"] },
    { actorId: "elsewhere", projectIds: [randomUUID()], permissions: ["session"] }] as Principal[];
  const nobody = () => [], entry = (...findReaderActorIds: string[]) => load({ groupHarness: [{ projectId, enabled: true, actorId: "harness", defect: { owner: "dev" }, findReaderActorIds }] });
  for (const names of [[], ["reviewer"]]) { const loaded = await entry(...names); assert.equal(loaded.groupHarness?.length, 1, loaded.groupHarnessError ?? ""); assert.deepEqual(findReaderProblems(loaded, people, nobody), []); }
  assert.deepEqual(findReaderProblems(await load({}), people, nobody), []);
  for (const name of ["reviewre", "mute", "elsewhere"]) {
    const problems = findReaderProblems(await entry("reviewer", name), people, nobody), health = await configurationReport([], async () => ({ problems }), () => {})();
    assert.deepEqual(health, { state: "partly", sections: [{ section: "groupHarness", state: "partly" }] });
    assert.match(problems[0]!.detail, /^0\.findReaderActorIds\.1: /); assert.doesNotMatch(JSON.stringify(problems), new RegExp(name));
  }
  const wrong = await load({ groupHarness: [{ projectId, enabled: true, actorId: "harness", defect: { owner: "dev" }, findReaderActorIds: "reviewer" }] });
  assert.deepEqual([wrong.groupHarness, wrong.problems.map(({ section }) => section)], [undefined, ["groupHarness"]]);
});

test("somebody named for 按词找 who may speak for several groups is said by /health too, with how many groups and no name", async () => {
  const people = [{ actorId: "reviewer", projectIds: [projectId], permissions: ["session"] }, { actorId: "assistant", projectIds: [projectId], permissions: ["session"] }] as Principal[];
  const said = async (signers: Array<string | null>, enabled = true) => {
    const loaded = await load({ groupHarness: [{ projectId, enabled, actorId: "harness", defect: { owner: "dev" }, findReaderActorIds: ["reviewer", "assistant"] }] });
    return (findReaderProblems(loaded, people, asked => { assert.equal(asked, projectId); return signers; })).map(({ section, state, detail }) => [section, state, detail]);
  };
  const out = (n: number, own: number, untold: number) => `0.findReaderActorIds.${n}: shut out, as it may speak for several groups: it signs for ${own}, and for ${untold} nobody can tell who signs`;
  assert.deepEqual([await said([]), await said(["assistant", "other", "other"]), await said([null, "other"])], [[], [], []], "one group is its own");
  assert.deepEqual(await said([null, "other", null]), [["groupHarness", "partly", `${out(0, 0, 2)}; ${out(1, 0, 2)}`]]);
  assert.deepEqual(await said([null, "assistant"]), [["groupHarness", "partly", out(1, 1, 1)]]);
  assert.deepEqual(await said(["assistant", "assistant"]), [["groupHarness", "partly", out(1, 2, 0)]]);
  assert.deepEqual(await said([null, null], false), [], "turned off, nobody is let in anyway");
  // Asked again each time, and the log has each reason once: first the name, then the groups, then fewer of them, and nothing once it is known who signs.
  const lines: string[] = [], loaded = await load({ groupHarness: [{ projectId, enabled: true, actorId: "harness", defect: { owner: "dev" }, findReaderActorIds: ["reviewer"] }] });
  let known: Principal[] = [], signers: Array<string | null> = [null, null, null];
  const report = configurationReport([], async () => ({ problems: findReaderProblems(loaded, known, () => signers) }), line => lines.push(line));
  const told = async () => { const { state, sections } = await report(); assert.deepEqual(await report(), { state, sections }); return [state, sections.map(one => `${one.section} ${one.state}`), lines.splice(0)]; };
  const partly = (detail: string) => ["partly", ["groupHarness partly"], [`Private configuration partly: groupHarness partly. groupHarness: ${detail}`]];
  assert.deepEqual(await told(), partly("0.findReaderActorIds.0: not in the identity file for this project with session"));
  known = people; assert.deepEqual(await told(), partly(out(0, 0, 3)));
  signers = [null, null, "assistant"]; assert.deepEqual(await told(), partly(out(0, 0, 2)));
  signers = [null, "other", "assistant"]; assert.deepEqual(await told(), ["ok", [], ["Private configuration: every section is right again."]]);
});

test("who signs for the groups is asked apart from /health, which never waits for it and keeps what was answered last", async () => {
  const other = randomUUID(), asked: string[] = [], lines: string[] = [], loaded = await load({ groupHarness: [{ projectId, enabled: true, actorId: "harness", defect: { owner: "dev" }, findReaderActorIds: ["reviewer"] }] });
  let projects = async () => [other, projectId], sessions: (id: string) => Promise<string[]> = async () => ["one", "two"], signer: (id: string) => Promise<string | null> = async () => null;
  const signers = new GroupSigners({ projects: () => projects(), groupSessions: id => { asked.push(id); return sessions(id); }, signer: (id, sessionId) => { asked.push(`${id} ${sessionId}`); return signer(sessionId); } });
  const people = [{ actorId: "reviewer", projectIds: [projectId], permissions: ["session"] }] as Principal[], report = configurationReport([], async () => ({ problems: findReaderProblems(loaded, people, signers.of) }), line => lines.push(line));
  const said = async () => [(await report()).state, lines.splice(0).length], away = async () => { throw new Error("the database is away"); };
  assert.deepEqual([await said(), asked], [["ok", 0], []], "not asked so far, and /health does not ask");
  await signers.look(); assert.deepEqual([signers.of(projectId), asked], [[null, null], [other, `${other} one`, `${other} two`, projectId, `${projectId} one`, `${projectId} two`]]);
  assert.deepEqual([await said(), await said()], [["partly", 1], ["partly", 0]]);
  // Whatever cannot be asked: it stays as it was, and the log is not told that all is right.
  sessions = away; await signers.look(); assert.deepEqual(await said(), ["partly", 0]);
  sessions = async () => ["one", "two"]; signer = async id => id === "two" ? away() : "somebody"; await signers.look(); assert.deepEqual([signers.of(projectId), await said()], [[null, null], ["partly", 0]], "half of an answer is none");
  signer = async () => null; projects = away; await signers.look(); assert.deepEqual(await said(), ["partly", 0]);
  projects = async () => [other, projectId]; signer = async () => "somebody"; sessions = async id => id === other ? away() : ["one", "two"];
  await signers.look(); assert.deepEqual([signers.of(other), signers.of(projectId), await said()], [[null, null], ["somebody", "somebody"], ["ok", 1]], "one project is not kept from its answer by another");
  // An answer that does not come: /health does not wait, and no second question is put after the first.
  let answer = (_sessions: string[]) => {}; sessions = () => new Promise(done => { answer = done; }); asked.length = 0;
  const waiting = signers.look(); await signers.look(); await new Promise(setImmediate); assert.deepEqual([asked, await said()], [[other], ["ok", 0]]);
  sessions = async () => []; answer([]); await waiting; assert.deepEqual([asked, signers.of(other)], [[other, projectId], []]);
  await signers.look(); assert.equal(asked.length, 4, "and the next round asks again");
});
