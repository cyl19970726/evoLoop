import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BasisSet, RuntimeRunRecord, TaskRevision } from "@evoloop/contracts";
import { buildLightweightInput } from "../src/runtime/lightweight-input.js";
import { acceptorMethodGuidance, parseMethodSkill, taskMethodLines, taskMethodSource } from "../src/task-methods/index.js";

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

test("methods are read at the source commit: describe, list, and what a handoff may say", async t => {
  const root = sourceRepo({ "method-sample": methodSkill("照原型改界面"), "method-approved": methodSkill("定时工作", "approved"),
    "evoloop-workflow": "---\nname: evoloop-workflow\ndescription: business work\n---\n# body\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = taskMethodSource(root);
  const sample = await source.describe("method-sample");
  assert.equal(sample?.title, "照原型改界面");
  assert.match(sample!.commit, /^[a-f0-9]{40}$/);
  assert.equal(sample!.contentHash, hash(methodSkill("照原型改界面")));
  assert.equal(await source.describe("evoloop-workflow"), null, "a Role skill is not a method");
  assert.equal(await source.describe("missing-method"), null);
  assert.equal(await source.describe("../etc"), null);
  assert.deepEqual((await source.list()).map(value => value.name).sort(), ["method-approved", "method-sample"]);
  assert.equal(await source.forHandoff(null), null);
  assert.deepEqual(await source.forHandoff("new"), { state: "new" });
  assert.deepEqual(await source.forHandoff("missing-method"), { state: "unreadable", name: "missing-method" });
  assert.equal((await source.forHandoff("method-approved") as { method: { maturity: string } }).method.maturity, "approved");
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

test("an acceptance handoff names the same commit and hash through the acceptor's own Role, or no read when it has no Role", () => {
  const projectId = randomUUID(), roleId = randomUUID();
  const method = { state: "skill" as const, method: { name: "method-sample", title: "照原型改界面", maturity: "approved" as const,
    path: ".agents/skills/method-sample/SKILL.md", commit: "c".repeat(40), contentHash: "d".repeat(64) } };
  const text = acceptorMethodGuidance(method, projectId, roleId);
  assert.match(text, /方法「照原型改界面」（已认可）。照它的“怎么验”验收/);
  assert.match(text, new RegExp(`get '/api/projects/${projectId}/roles/${roleId}/skills/method-sample\\?commit=c{40}&hash=d{64}'`));
  assert.doesNotMatch(acceptorMethodGuidance(method, projectId, null), /get '/);
  assert.doesNotMatch(acceptorMethodGuidance(method, projectId, "system"), /get '/);
  assert.match(acceptorMethodGuidance({ state: "new" }, projectId, roleId), /按三问验收/);
});
