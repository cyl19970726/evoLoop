import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseAuthConfig, tokenFingerprintPrefix, type AuthConfig } from "@evoloop/contracts";
import { runCli } from "../src/application.ts";
import { finishKey, newKey, type Person } from "../src/identity-key.ts";

const old = "o".repeat(43), projectId = randomUUID();
const owner = { token: old, actorId: "owner", projectIds: [projectId], permissions: ["task", "management"], identityKind: "human" };
const agent = { token: "a".repeat(43), actorId: "agent", projectIds: [projectId], permissions: ["task"], sessionIds: [randomUUID()] };

async function place(t: TestContext, ...entries: object[]) {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-identity-key-")), file = join(dir, "auth.json");
  t.after(async () => { await chmod(dir, 0o700); await rm(dir, { recursive: true, force: true }); });
  await writeFile(file, JSON.stringify(entries), { mode: 0o600 });
  return { dir, file, text: () => readFile(file, "utf8"), read: async () => parseAuthConfig(JSON.parse(await readFile(file, "utf8"))) };
}
/** Somebody who types these answers, one after another, and whose clipboard is looked at. */
function person(...answers: Array<string | (() => Promise<string>)>) {
  const at = { told: "", copied: [] as string[], held: "what was there before", questions: 0 };
  const who: Person = { tell: text => { at.told += text; }, ask: async text => { at.told += text; at.questions += 1; const next = answers.shift(); return typeof next === "function" ? next() : next ?? ""; },
    copy: async text => { at.copied.push(text); at.held = text; }, clipboard: async () => at.held };
  return Object.assign(at, { who });
}
/** Whose key this is, as the service reads it; that the service does is in tests/integration/identity-fingerprint-decision.test.ts. */
const actorOf = async (key: string, read: () => Promise<AuthConfig>) => {
  const print = createHash("sha256").update(tokenFingerprintPrefix).update(key).digest("hex");
  return (await read()).find(entry => entry.token === key || entry.tokenFingerprint === print)?.actorId ?? null;
};

test("a new key is only in the clipboard: the file gets its fingerprint, the old key stays good, and the second step drops it", async t => {
  const at = await place(t, owner, agent), one = person("做好了", async () => { assert.equal(one.held, one.copied[0], "it is there until the person says it is used"); return ""; });
  const result = await newKey(at.file, "owner", one.who), key = one.copied[0]!;
  assert.ok(key.length >= 43);
  assert.equal(await actorOf(key, at.read), "owner");
  assert.equal(await actorOf(old, at.read), "owner");
  const [first, second, third] = await at.read();
  assert.deepEqual([first, third], [owner, agent], "nothing that stood there is changed");
  assert.equal(second!.token, undefined);
  const { tokenFingerprint, ...opens } = second!, { token: _, ...opened } = owner;
  assert.deepEqual(opens, opened, "it opens what the old one opens");
  for (const words of [await at.text(), one.told, JSON.stringify(result)]) assert.equal(words.includes(key), false);
  for (const words of [one.told, JSON.stringify(result)]) assert.equal(words.includes(tokenFingerprint!) || words.includes(old), false);
  assert.match(one.told, /正在跑的这一版[\s\S]*要你决定[\s\S]*旧钥匙都答完[\s\S]*自带的“终端”/, "what must be done first is said before anything is made");
  assert.doesNotMatch(one.told, /把钥匙，|readerActorId/, "and not what does not concern this identity");
  assert.equal(one.held, "", "and then the clipboard is cleared");
  assert.deepEqual(await readdir(at.dir), ["auth.json"], "no copy of a file with the old key stays");
  assert.equal((await stat(at.file)).mode & 0o777, 0o600);

  const two = person("登进去了"), finished = await finishKey(at.file, "owner", two.who);
  assert.equal(finished.removed, 1);
  assert.equal(await actorOf(key, at.read), "owner");
  assert.equal(await actorOf(old, at.read), null);
  assert.equal((await at.text()).includes(old), false);
  assert.equal(await actorOf(agent.token, at.read), "agent");
  assert.deepEqual(await readdir(at.dir), ["auth.json"]);
});

test("without the typed word nothing is made and nothing is changed", async t => {
  const at = await place(t, owner, agent), before = await at.text();
  for (const answer of ["", "y", "是", async () => { throw new Error("the terminal is gone"); }]) {
    const one = person(answer);
    await assert.rejects(newKey(at.file, "owner", one.who), /没有确认/);
    assert.deepEqual(one.copied, []);
    assert.equal(one.held, "what was there before");
  }
  assert.equal(await at.text(), before);
  await newKey(at.file, "owner", person("做好了").who);
  const pending = await at.text();
  await assert.rejects(finishKey(at.file, "owner", person("做好了").who), /没有确认/);
  assert.equal(await at.text(), pending);
});

test("a key that was lost before it was used is replaced by the next one, and the key in use is not", async t => {
  const at = await place(t, owner), lost = person("做好了"), again = person("做好了");
  await newKey(at.file, "owner", lost.who);
  await newKey(at.file, "owner", again.who);
  assert.match(again.told, /有 2 把钥匙[\s\S]*还没收尾/);
  assert.equal((await at.read()).length, 2);
  assert.deepEqual([await actorOf(old, at.read), await actorOf(lost.copied[0]!, at.read), await actorOf(again.copied[0]!, at.read)], ["owner", null, "owner"]);
  await finishKey(at.file, "owner", person("登进去了").who);
  // From here on the identity has a fingerprint alone, and is changed the same way.
  const third = person("做好了");
  await newKey(at.file, "owner", third.who);
  assert.deepEqual([await actorOf(again.copied[0]!, at.read), await actorOf(third.copied[0]!, at.read)], ["owner", "owner"]);
});

test("what would shut somebody out is refused, and the file stays as it was", async t => {
  const elsewhere = { ...owner, token: "e".repeat(43), projectIds: [randomUUID()] };
  const cases: Array<[object[], string, typeof newKey | typeof finishKey, RegExp]> = [
    [[owner], "nobody", newKey, /没有“nobody”/],
    [[owner, elsewhere], "owner", newKey, /分不清/],
    [[owner, elsewhere], "owner", finishKey, /分不清/],
    [[owner], "owner", finishKey, /只有一条/],
    [[owner, { ...owner, token: "n".repeat(43) }], "owner", finishKey, /关在外面/],
  ];
  for (const [entries, actor, run, words] of cases) {
    const at = await place(t, ...entries), before = await at.text(), one = person("做好了", "登进去了");
    await assert.rejects(run(at.file, actor, one.who), words);
    assert.equal(one.questions, 0, "it is refused before anything is asked");
    assert.equal(await at.text(), before);
  }
});

test("a file that changed meanwhile, or that cannot be replaced, is whole and as it was, and no key is left behind", async t => {
  const at = await place(t, owner), theirs = JSON.stringify([owner, agent]);
  const one = person(async () => { await writeFile(at.file, theirs); return "做好了"; });
  await assert.rejects(newKey(at.file, "owner", one.who), /被别处改过/);
  assert.equal(await at.text(), theirs);
  assert.equal(one.held, "");
  assert.deepEqual(await readdir(at.dir), ["auth.json"]);
  await chmod(at.dir, 0o500);
  const two = person("做好了");
  await assert.rejects(newKey(at.file, "owner", two.who));
  assert.equal(await at.text(), theirs);
  assert.equal(two.held, "");
});

test("what else has a key of this name, and an identity that only reads, is told of before anything is done", async t => {
  const reader = { token: "r".repeat(43), actorId: "reader", projectIds: [projectId] }, at = await place(t, owner, { ...owner, token: "s".repeat(43) }, reader), before = await at.text();
  const one = person(""), two = person("");
  await assert.rejects(newKey(at.file, "owner", one.who), /没有确认/);
  assert.match(one.told, /有 2 把钥匙，别的电脑、脚本在用的也算在里面。最后收尾时只留这次新造的/);
  assert.doesNotMatch(one.told, /还没收尾/, "one with its token was not made here");
  await assert.rejects(newKey(at.file, "reader", two.who), /没有确认/);
  assert.match(two.told, /readerActorId/);
  assert.equal(await at.text(), before);
  await newKey(at.file, "owner", person("做好了").who);
  const last = person("");
  await assert.rejects(finishKey(at.file, "owner", last.who), /没有确认/);
  assert.match(last.told, /别的 2 把都去掉。别的电脑、脚本在用的也算在里面/);
});

test("what a killed run left beside the file, with everybody's keys in it, is gone after the next one; other files are not touched", async t => {
  const at = await place(t, owner), left = `auth.json.${randomUUID()}.tmp`, others = ["auth.json.mine.tmp", `other.json.${randomUUID()}.tmp`];
  for (const name of [left, ...others]) await writeFile(join(at.dir, name), "x");
  await newKey(at.file, "owner", person("做好了").who);
  assert.deepEqual((await readdir(at.dir)).sort(), ["auth.json", ...others].sort());
});

test("a link to the file stays a link, and what was copied since is left alone", async t => {
  const at = await place(t, owner), link = join(at.dir, "link.json");
  await symlink(at.file, link);
  const one = person("做好了", async () => { one.held = "something else"; return ""; });
  await newKey(link, "owner", one.who);
  assert.equal((await at.read()).length, 2, "the file itself is the one that is written");
  assert.deepEqual(await readdir(at.dir), ["auth.json", "link.json"]);
  assert.equal(one.held, "something else");
});

test("the command is for a person at a terminal: a program that runs it gets nothing", { skip: process.stdin.isTTY === true }, async t => {
  const at = await place(t, owner), before = await at.text();
  for (const more of [[], ["--finish"]]) {
    let stdout = "", stderr = "";
    const code = await runCli(["identity", "key", "--file", at.file, "--actor", "owner", ...more], {}, { stdout: text => { stdout += text; }, stderr: text => { stderr += text; } });
    assert.equal(code, 1);
    assert.equal(stdout, "");
    assert.equal(JSON.parse(stderr).error.code, "PERSON_REQUIRED");
  }
  assert.equal(await at.text(), before);
});
