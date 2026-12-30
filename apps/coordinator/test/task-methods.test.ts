import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BasisSet, RuntimeRunRecord, TaskRevision } from "@evoloop/contracts";
import { buildLightweightInput } from "../src/runtime/lightweight-input.js";
import type { GivenPage, RuleNow, WorkRule } from "@evoloop/contracts/work-rules";
import { WorkflowService } from "@evoloop/core";
import { buildServer } from "../src/server.js";
import { ConfigurationSectionClosed } from "../src/configuration-sections.js";
import { acceptorMethodGuidance, acceptorPrototypeGuidance, methodReadCommand, parseMethodSkill, prototypePageLines, readsPrototypePage, taskMethodLines, taskMethodSource } from "../src/task-methods/index.js";

const project = randomUUID();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const methodSkill = (title: string, maturity?: string) =>
  `---\nname: method-sample\ndescription: 样例\nmetadata:\n  kind: task-method\n  title: ${title}\n${maturity ? `  maturity: ${maturity}\n` : ""}---\n\n# ${title}\n`;

function sourceRepo(skills: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "task-methods-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
  git("init", "-q");
  for (const [name, body] of Object.entries(skills)) {
    mkdirSync(join(root, ".agents/skills", name), { recursive: true });
    writeFileSync(join(root, ".agents/skills", name, "SKILL.md"), body);
  }
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "skills");
  return root;
}

test("only a skill that declares metadata.kind task-method is a method; maturity defaults to trial", () => {
  assert.deepEqual(parseMethodSkill("method-sample", methodSkill("照原型改界面")), { name: "method-sample", title: "照原型改界面", maturity: "trial" });
  assert.equal(parseMethodSkill("method-sample", methodSkill("照原型改界面", "approved"))?.maturity, "approved");
  assert.equal(parseMethodSkill("evoloop-workflow", "---\nname: evoloop-workflow\ndescription: business work\n---\n# body\n"), null);
  assert.equal(parseMethodSkill("plain", "# no front matter\n"), null);
});

test("a page's `parts` line says what a Task of its kind hands in; without the line the fields are not there at all", () => {
  const page = (line: string) => parseMethodSkill("method-sample", methodSkill("改软件").replace("  title:", `${line}\n  title:`))!;
  assert.deepEqual(page("  parts: PR"), { name: "method-sample", title: "改软件", maturity: "trial", parts: ["pull_request"] });
  assert.deepEqual(page('  parts: "PR、文档 , 画稿，链接、PR"').parts, ["pull_request", "document", "prototype", "link"], "each once, in the page's order");
  assert.deepEqual(page("  parts: PR、截屏、pull_request"), { name: "method-sample", title: "改软件", maturity: "trial", parts: ["pull_request"], unknownParts: ["截屏", "pull_request"] });
  assert.deepEqual(page("  parts:"), { name: "method-sample", title: "改软件", maturity: "trial" }, "an empty line does not take the next one for its value");
});

test("every method page in this repository names only pieces the service knows, and 改软件 asks for a PR", () => {
  const skills = new URL("../../../.agents/skills/", import.meta.url), found = readdirSync(skills).flatMap(name => {
    try { return parseMethodSkill(name, readFileSync(new URL(`${name}/SKILL.md`, skills), "utf8")) ?? []; } catch { return []; }
  });
  assert.ok(found.length >= 3, `method pages were read: ${found.map(page => page.name).join(", ")}`);
  for (const page of found) assert.equal(page.unknownParts, undefined, `${page.name} names a piece that does not exist: ${page.unknownParts?.join("、")}`);
  assert.deepEqual(found.find(page => page.name === "method-change-software")?.parts, ["pull_request"]);
  assert.equal(found.find(page => page.name === "method-prototype-ui")?.parts, undefined);
});

test("methods are read at the source commit: describe, list, and what a handoff may say", async t => {
  const root = sourceRepo({ "method-sample": methodSkill("照原型改界面"), "method-approved": methodSkill("定时工作", "approved"),
    "evoloop-workflow": "---\nname: evoloop-workflow\ndescription: business work\n---\n# body\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = taskMethodSource(root);
  const sample = await source.describe("method-sample", project);
  assert.equal(sample?.title, "照原型改界面");
  assert.match(sample!.commit!, /^[a-f0-9]{40}$/);
  assert.equal(sample!.contentHash, hash(methodSkill("照原型改界面")));
  assert.equal(await source.describe("evoloop-workflow", project), null, "a Role skill is not a method");
  assert.equal(await source.describe("missing-method", project), null);
  assert.equal(await source.describe("../etc", project), null);
  assert.deepEqual((await source.list(project)).map(value => value.name).sort(), ["method-approved", "method-sample"]);
  assert.equal(await source.forHandoff(null, project), null);
  assert.deepEqual(await source.forHandoff("new", project), { state: "new" });
  assert.deepEqual(await source.forHandoff("missing-method", project), { state: "unreadable", name: "missing-method" });
  assert.equal((await source.forHandoff("method-approved", project) as { method: { maturity: string } }).method.maturity, "approved");
});

test("a page that the project keeps as a document is read there once somebody agreed to it, and nowhere else is it looked for when it cannot be read", async t => {
  const root = sourceRepo({ "method-sample": methodSkill("照原型改界面"), "method-other": methodSkill("定时工作") });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const documentId = randomUUID(), revisionId = randomUUID(), text = methodSkill("照画稿改界面", "approved").replace("  title:", "  parts: PR\n  title:");
  let found: RuleNow = { state: "not_agreed" }, rules = async (): Promise<WorkRule[]> => [{ name: "method-sample", documentId, members: "all", asks: "user" }];
  const asked: unknown[] = [], source = taskMethodSource(root, { of: projectId => projectId === project ? rules() : Promise.resolve([]), read: async (...of) => { asked.push(of); return found; }, version: async () => null });
  const title = async (of = project) => (await source.describe("method-sample", of))?.title;
  // Not agreed to yet, or taken down again: as before it was there.
  assert.equal(await title(), "照原型改界面");
  found = { state: "taken_down" }; assert.equal(await title(), "照原型改界面");
  found = { state: "in_force", documentId, revisionId, contentHash: hash(text), body: text, agreedBy: "owner", agreedAt: "2026-12-28T01:00:00.000Z" };
  assert.deepEqual(await source.describe("method-sample", project), { name: "method-sample", title: "照画稿改界面", maturity: "approved", parts: ["pull_request"], contentHash: hash(text),
    document: { documentId, revisionId, agreedBy: "owner", agreedAt: "2026-12-28T01:00:00.000Z" } });
  assert.equal(await title(randomUUID()), "照原型改界面", "another project has its own");
  assert.deepEqual((await source.list(project)).map(page => [page.title, "document" in page]).sort(), [["定时工作", false], ["照画稿改界面", true]]);
  // Whoever is in a transaction reads it in that one.
  const reader = {} as never; await source.describe("method-sample", project, reader); assert.equal((asked.at(-1) as unknown[])[2], reader);
  // It is written down where it stands and cannot be read there: that is said, and the one of the code does not take its place.
  for (const now of [{ state: "unreadable", why: "没有这份文档" }, { ...found, body: "# 没有开头那几行\n" }] as RuleNow[]) {
    found = now;
    assert.equal(await source.describe("method-sample", project), null);
    assert.deepEqual(await source.forHandoff("method-sample", project), { state: "unreadable", name: "method-sample" });
    assert.deepEqual((await source.list(project)).map(page => page.name), ["method-other"]);
    const [state] = await source.rules(project); assert.equal(state!.state, "unreadable"); assert.ok(state!.why);
  }
  // Wrong is not off: nobody is told that there is no such page.
  rules = async () => { throw new ConfigurationSectionClosed("workRules"); };
  for (const ask of [() => source.describe("method-sample", project), () => source.forHandoff("method-sample", project), () => source.list(project)]) await assert.rejects(ask, ConfigurationSectionClosed);
});

test("what a Run was given is what it and whoever checks it read, though the page changed since", async t => {
  const root = sourceRepo({ "method-sample": methodSkill("照原型改界面") }), other = methodSkill("改过的");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const documentId = randomUUID(), before = randomUUID(), texts = new Map<string, string>([[before, methodSkill("先前的一版")]]);
  const now: RuleNow = { state: "in_force", documentId, revisionId: randomUUID(), contentHash: hash(other), body: other, agreedBy: "owner", agreedAt: "2026-12-28T02:00:00.000Z" };
  const source = taskMethodSource(root, { of: async () => [{ name: "method-sample", documentId, members: "all", asks: "user" }], read: async () => now,
    version: async (_, id, revisionId) => { const body = id === documentId && texts.get(revisionId); return body ? { body, contentHash: hash(body), agreedBy: "owner", agreedAt: "2026-12-28T01:00:00.000Z" } : null; } });
  const given = async (page: GivenPage) => { const got = await source.forHandoff("method-sample", project, page); return got?.state === "skill" ? got.method.title : got?.state; };
  const code = (await taskMethodSource(root).describe("method-sample", project))!;
  assert.equal(await given({ name: "method-sample", contentHash: hash(texts.get(before)!), document: { documentId, revisionId: before } }), "先前的一版");
  assert.equal(await given({ name: "method-sample", contentHash: code.contentHash, commit: code.commit! }), "照原型改界面", "given before the project kept it as a document");
  // Not to be read any more, or not that text: it is not silently another version.
  assert.equal(await given({ name: "method-sample", contentHash: hash(other), document: { documentId, revisionId: before } }), "unreadable");
  assert.equal(await given({ name: "method-sample", contentHash: code.contentHash, commit: "f".repeat(40) }), "unreadable");
  assert.equal(await given({ name: "method-other", contentHash: code.contentHash, commit: code.commit! }), "改过的", "it was not given this page");
});

test("a page kept as a document is read at its version, by whoever does the work and by whoever checks it", () => {
  const documentId = randomUUID(), revisionId = randomUUID(), projectId = randomUUID();
  const page = { state: "skill" as const, method: { name: "method-sample", title: "照画稿改界面", maturity: "trial" as const, contentHash: "b".repeat(64), document: { documentId, revisionId, agreedBy: "owner", agreedAt: "2026-12-28T01:00:00.000Z" } } };
  const read = `get '/api/projects/${projectId}/documents/${documentId}/revisions/${revisionId}'`;
  assert.equal(methodReadCommand(page, projectId, null), read); assert.equal(methodReadCommand(page, projectId, randomUUID()), read, "a Role is not asked for");
  assert.match(acceptorMethodGuidance(page, projectId, null), new RegExp(`读这份方法的固定版本：${read.replaceAll("/", "\\/")}`));
});

test("executor and acceptor are pointed at the same fixed method, each told what to do with it", () => {
  const method = { state: "skill" as const, method: { name: "method-sample", title: "照原型改界面", maturity: "trial" as const,
    path: ".agents/skills/method-sample/SKILL.md", commit: "a".repeat(40), contentHash: "b".repeat(64) } };
  const executor = taskMethodLines(method, "executor", "cli get X"), acceptor = taskMethodLines(method, "acceptor", "get X");
  assert.match(executor, /方法「照原型改界面」（试行）。照它的“怎么做”执行/);
  assert.match(executor, /\ncli get X$/);
  assert.match(acceptor, /照它的“怎么验”验收：像使用的人那样照做一遍/);
  assert.match(acceptor, /数据和测试对不对是作者的自检，不算验收/);
  assert.match(taskMethodLines({ state: "new" }, "executor", null), /没有现成方法。动手前先答三问.*结果给谁用？/);
  assert.match(taskMethodLines({ state: "new" }, "acceptor", null), /按三问验收/);
  assert.match(taskMethodLines({ state: "unreadable", name: "gone" }, "acceptor", null), /方法「gone」现在读不到/);
});

test("the worker handoff carries the Task's method in both protocols and stays unchanged without one", () => {
  const projectId = randomUUID(), taskId = randomUUID(), taskRevisionId = randomUUID(), basisSetId = randomUUID();
  const documentId = randomUUID(), revisionId = randomUUID(), roleId = randomUUID();
  const content = "# 今天页改成日报\n\n让使用者早上一眼看到昨天做成了什么。";
  const queueInput = JSON.stringify({ protocol: "evoloop-run-v2", taskId, taskRevisionId, basisSetId, kind: "queue.claim", reason: null,
    previousRun: null, answers: [], channel: { discussionId: randomUUID(), recipientActorId: "recipient", issuerActorId: "lead" } });
  const revision = { projectId, taskId, id: taskRevisionId, title: "今天页改成日报", content, contentDocumentId: documentId,
    contentRevisionId: revisionId, acceptance: "读得出昨天做成了什么", method: "method-sample" } as TaskRevision;
  const basis = { id: basisSetId, taskRevisionId, members: [{ documentId, revisionId }] } as BasisSet;
  const documents = [{ documentId, revisionId, contentHash: hash(content), format: "markdown", mediaType: "text/markdown",
    bodyBytes: Buffer.byteLength(content), assetCount: 0, assetBytes: 0 }];
  const cli = { command: "/private/bound-cli", actorId: "recipient" };
  const role = { roleId, revisionId: randomUUID(), skills: [] };
  const method = { state: "skill" as const, method: { name: "method-sample", title: "照原型改界面", maturity: "trial" as const,
    path: ".agents/skills/method-sample/SKILL.md", commit: "a".repeat(40), contentHash: "b".repeat(64) } };
  const run = (input: string) => ({ projectId, id: randomUUID(), taskId, taskRevisionId, basisSetId, sessionId: randomUUID(),
    operationId: randomUUID(), input, inputHash: hash(input) }) as RuntimeRunRecord;

  const queued = run(queueInput);
  const withMethod = buildLightweightInput(queued, revision, basis, documents, cli, role, null, method).input;
  assert.match(withMethod, /## 这一类事的方法\n方法「照原型改界面」（试行）。照它的“怎么做”执行/);
  assert.match(withMethod, new RegExp(`/private/bound-cli get '/api/projects/${projectId}/roles/${roleId}/skills/method-sample\\?commit=a{40}&hash=b{64}'`));
  assert.ok(withMethod.indexOf("## 这一类事的方法") < withMethod.indexOf("## 反馈与交付"));
  assert.match(buildLightweightInput(queued, revision, basis, documents, cli, role, null, { state: "new" }).input, /没有现成方法。动手前先答三问/);
  assert.doesNotMatch(buildLightweightInput(queued, revision, basis, documents, cli, role, null).input, /这一类事的方法/);

  const legacy = run("Do the work");
  const packet = JSON.parse(buildLightweightInput(legacy, revision, basis, documents, cli, role, null, method).input.split("\n")[1]!);
  assert.equal(packet.taskMethod.method.name, "method-sample");
  assert.match(packet.taskMethod.read, /skills\/method-sample\?commit=/);
  assert.equal("taskMethod" in JSON.parse(buildLightweightInput(legacy, revision, basis, documents, cli, role, null).input.split("\n")[1]!), false);
});

test("the worker is told what the Task hands in, a fixed drawing left out; a Task without pieces keeps the very same message", () => {
  const projectId = randomUUID(), taskId = randomUUID(), taskRevisionId = randomUUID(), basisSetId = randomUUID(), documentId = randomUUID(), revisionId = randomUUID();
  const content = "把装法写清楚。", cli = { command: "/private/bound-cli", actorId: "recipient" };
  const revision = { projectId, taskId, id: taskRevisionId, title: "写装法", content, contentDocumentId: documentId, contentRevisionId: revisionId, acceptance: "装得上" } as TaskRevision;
  const drawn = { ...revision, visualEvidence: { affectsInterface: true } } as TaskRevision;
  const basis = { id: basisSetId, taskRevisionId, members: [{ documentId, revisionId }] } as BasisSet;
  const documents = [{ documentId, revisionId, contentHash: hash(content), format: "markdown", mediaType: "text/markdown", bodyBytes: Buffer.byteLength(content), assetCount: 0, assetBytes: 0 }];
  const queued = JSON.stringify({ protocol: "evoloop-run-v2", taskId, taskRevisionId, basisSetId, kind: "queue.claim", reason: null,
    previousRun: null, answers: [], channel: { discussionId: randomUUID(), recipientActorId: "recipient", issuerActorId: "lead" } });
  const agreed = (parts?: unknown[]) => ({ projectId, taskId, taskRevisionId, consumer: "checker", useRequired: true, evidence: null, stopCondition: null, ...(parts && { parts }) }) as never;
  const parts = [{ kind: "pull_request", name: "PR" }, { kind: "prototype", name: "画稿" }, { kind: "document", name: "装法说明" }, { kind: "link", name: "链接", without: "不对外" }];
  for (const input of [queued, "Do the work"]) {
    const run = { projectId, id: randomUUID(), taskId, taskRevisionId, basisSetId, sessionId: randomUUID(), operationId: randomUUID(), input, inputHash: hash(input) } as RuntimeRunRecord;
    const text = (wanted?: unknown[], of = revision) => buildLightweightInput(run, of, basis, documents, cli, null, agreed(wanted)).input;
    assert.match(text(parts), /这件任务要交 3 样，少一样交不上/);
    assert.match(text(parts), /- PR：写在主件：PR 网址，加 40 位完整提交/);
    assert.match(text(parts), /- 文档「装法说明」：系统里的一份文档，指到哪一版/);
    assert.doesNotMatch(text(parts), /链接/, "what is not wanted is not asked for");
    assert.match(text(parts, drawn), /要交 2 样/);
    assert.doesNotMatch(text(parts, drawn), /画稿/, "the drawing is already on the Task");
    // Nothing is added for a Task without pieces: whatever the message says, it says without a word about them.
    assert.doesNotMatch(text(), /要交的几样|handIn|这件任务要交/);
    const { handIn: _, ...packet } = input === queued ? { handIn: null } : JSON.parse(text(parts).split("\n")[1]!);
    assert.equal(text(), input === queued ? text(parts).replace(/\n## 要交的几样\n[^]*?\n(?=\n## )/, "") : text(parts).replace(/\n.*/, () => `\n${JSON.stringify(packet)}`), "and is otherwise the same");
  }
});

test("a Task with the drawing among its pieces sends both sides to the prototype page too, beside its own method; no other Task does", () => {
  const drawing = { kind: "prototype" as const, name: "画稿" }, pr = { kind: "pull_request" as const, name: "PR" };
  assert.equal(readsPrototypePage("method-change-software", true, [pr, drawing]), true);
  for (const [method, page, parts] of [["method-prototype-ui", true, [pr, drawing]], ["method-change-software", false, [pr, drawing]], ["method-change-software", undefined, [pr, drawing]],
    ["method-change-software", true, [pr]], ["method-change-software", true, null], ["method-change-software", true, [{ ...drawing, without: "不画了" }]]] as const)
    assert.equal(readsPrototypePage(method, page, parts as never), false, JSON.stringify([method, page, parts]));

  const at = (name: string, title: string) => ({ state: "skill" as const, method: { name, title, maturity: "trial" as const, path: `.agents/skills/${name}/SKILL.md`, commit: "a".repeat(40), contentHash: "b".repeat(64) } });
  const own = at("method-change-software", "改软件"), prototype = at("method-prototype-ui", "照原型改界面");
  const projectId = randomUUID(), taskId = randomUUID(), taskRevisionId = randomUUID(), basisSetId = randomUUID(), documentId = randomUUID(), revisionId = randomUUID(), roleId = randomUUID();
  const revision = { projectId, taskId, id: taskRevisionId, title: "搜索", content: "让人搜得到。", contentDocumentId: documentId, contentRevisionId: revisionId, acceptance: "搜得到" } as TaskRevision;
  const basis = { id: basisSetId, taskRevisionId, members: [{ documentId, revisionId }] } as BasisSet;
  const documents = [{ documentId, revisionId, contentHash: hash(revision.content), format: "markdown", mediaType: "text/markdown", bodyBytes: Buffer.byteLength(revision.content), assetCount: 0, assetBytes: 0 }];
  const queued = JSON.stringify({ protocol: "evoloop-run-v2", taskId, taskRevisionId, basisSetId, kind: "queue.claim", reason: null,
    previousRun: null, answers: [], channel: { discussionId: randomUUID(), recipientActorId: "recipient", issuerActorId: "lead" } });
  for (const input of [queued, "Do the work"]) {
    const run = { projectId, id: randomUUID(), taskId, taskRevisionId, basisSetId, sessionId: randomUUID(), operationId: randomUUID(), input, inputHash: hash(input) } as RuntimeRunRecord;
    const text = (...page: [typeof prototype?]) => buildLightweightInput(run, revision, basis, documents as never, { command: "/private/bound-cli", actorId: "recipient" }, { roleId, revisionId: randomUUID(), skills: [] } as never, null, own, ...page).input;
    const both = text(prototype);
    assert.match(both, /方法「改软件」（试行）。照它的“怎么做”执行/);
    assert.match(both, /画稿这一样照「照原型改界面」那一页的“怎么做”/);
    assert.match(both, /skills\/method-change-software\?commit=/);
    assert.match(both, /skills\/method-prototype-ui\?commit=/);
    assert.doesNotMatch(text(), /照原型改界面|prototypePage/);
  }
  const acceptor = acceptorPrototypeGuidance(prototype, projectId, roleId);
  assert.match(acceptor, /那一页的“怎么验”：先读页面，再和画稿并排比/);
  assert.match(acceptor, new RegExp(`get '/api/projects/${projectId}/roles/${roleId}/skills/method-prototype-ui\\?commit=a{40}&hash=b{64}'`));
  assert.doesNotMatch(acceptorPrototypeGuidance(prototype, projectId, null), /get '/, "no Role, no read");
  assert.match(prototypePageLines({ state: "unreadable", name: "method-prototype-ui" }, "executor", null), /现在读不到/);
});

test("an acceptance handoff names the same commit and hash through the acceptor's own Role, or no read when it has no Role", () => {
  const projectId = randomUUID(), roleId = randomUUID();
  const method = { state: "skill" as const, method: { name: "method-sample", title: "照原型改界面", maturity: "approved" as const,
    path: ".agents/skills/method-sample/SKILL.md", commit: "c".repeat(40), contentHash: "d".repeat(64) } };
  const text = acceptorMethodGuidance(method, projectId, roleId);
  assert.match(text, /方法「照原型改界面」（已认可）。照它的“怎么验”验收/);
  assert.match(text, new RegExp(`get '/api/projects/${projectId}/roles/${roleId}/skills/method-sample\\?commit=c{40}&hash=d{64}'`));
  for (const role of [null, "system"]) {
    assert.doesNotMatch(acceptorMethodGuidance(method, projectId, role), /get '/);
    for (const say of [acceptorMethodGuidance, acceptorPrototypeGuidance]) assert.match(say(method, projectId, role), /固定版本：method-sample，提交 c{40}，哈希 d{64}/, "which version is told all the same");
  }
  assert.doesNotMatch(acceptorMethodGuidance({ state: "unreadable" } as never, projectId, null), /固定版本：/);
  assert.match(acceptorMethodGuidance({ state: "new" }, projectId, roleId), /按三问验收/);
});

test("the pages a project keeps as rules are told also where the code's own cannot be read; that they cannot is said, not passed off as none", async t => {
  const token = "m".repeat(40), rule = { name: "method-sample", documentId: randomUUID(), state: "in_force" };
  let rules: unknown[] = [], closed = false, fails = true;
  const app = await buildServer({ service: new WorkflowService({} as never), credentials: [{ token, actorId: "owner", projectIds: [project], permissions: ["task"] }],
    taskMethods: async () => { if (fails) throw new Error("not a git repository: /somewhere/private"); return []; },
    workRules: async () => { if (closed) throw new ConfigurationSectionClosed("workRules"); return rules; } } as never);
  t.after(() => app.close());
  const read = async () => { const got = await app.inject({ url: `/api/projects/${project}/task-methods`, headers: { authorization: `Bearer ${token}` } }); return { status: got.statusCode, body: got.json(), text: got.body }; };
  const fresh = await read();
  assert.deepEqual([fresh.status, fresh.body.items, fresh.body.rules, fresh.body.itemsUnread], [200, [], undefined, true]); assert.doesNotMatch(fresh.text, /private/);
  rules = [rule]; assert.deepEqual((await read()).body, { items: [], itemsUnread: true, rules: [rule] });
  fails = false; assert.deepEqual((await read()).body, { items: [], rules: [rule] });
  // Which pages are rules is not known: nothing is told, whether the code can be read or not.
  closed = true; for (fails of [false, true]) assert.equal((await read()).body.items, undefined);
});

test("a page of the code was changed when its text was last written there, one kept as a document when its version was agreed to; a source without history does not say", async t => {
  const root = sourceRepo({ "method-old": methodSkill("旧的"), "method-new": methodSkill("新的") }), made = [root]; t.after(() => { for (const path of made) rmSync(path, { recursive: true, force: true }); });
  const commit = (at: string) => execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-am", "again"], { stdio: "pipe", env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } });
  for (const [name, at] of [["method-old", "2026-11-02T08:00:00+08:00"], ["method-new", "2026-11-05T08:00:00+08:00"]] as const) { writeFileSync(join(root, ".agents/skills", name, "SKILL.md"), `${methodSkill(name)}\n又改了一句。\n`); commit(at); }
  const changed = async (from: string, documents?: Parameters<typeof taskMethodSource>[1]) => Object.fromEntries((await taskMethodSource(from, documents).listChanged(project)).items.map(page => [page.name, page.changedAt]));
  assert.deepEqual(await changed(root), { "method-old": "2026-11-02T00:00:00.000Z", "method-new": "2026-11-05T00:00:00.000Z" });
  const rule: WorkRule = { name: "method-old", documentId: randomUUID(), members: "all", asks: "user" }, now: RuleNow = { state: "in_force", documentId: rule.documentId, revisionId: randomUUID(), contentHash: "a", body: methodSkill("旧的"), agreedBy: "owner", agreedAt: "2026-11-09T00:00:00.000Z" };
  assert.deepEqual(await changed(root, { of: async () => [rule], read: async () => now, version: async () => null }), { "method-new": "2026-11-05T00:00:00.000Z", "method-old": "2026-11-09T00:00:00.000Z" });
  // The code cannot be read: that is said, and what is kept as a document is there all the same.
  const bare = mkdtempSync(join(tmpdir(), "task-methods-bare-")); made.push(bare); const kept: Parameters<typeof taskMethodSource>[1] = { of: async () => [rule], read: async () => now, version: async () => null };
  const found = await taskMethodSource(bare, kept).listChanged(project); assert.deepEqual([found.unread, found.items.map(page => [page.name, page.title, page.changedAt])], [true, [["method-old", "旧的", "2026-11-09T00:00:00.000Z"]]]);
  await assert.rejects(taskMethodSource(root, { ...kept, read: async () => { throw new Error("database"); } }).listChanged(project), /database/, "that is no missing page");
  const shallow = mkdtempSync(join(tmpdir(), "task-methods-shallow-")); made.push(shallow); execFileSync("git", ["clone", "-q", "--depth", "1", `file://${root}`, shallow], { stdio: "pipe" });
  assert.deepEqual(await changed(shallow), { "method-old": null, "method-new": null });
});
