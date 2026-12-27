/** The flower shop of a trial stand (`flower.ts`): the repository it lays out, the fault it is made to have, `say`, and the lines that come in. */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { lay } from "../scripts/stand/flower.ts";
import { makePrograms, makeRepository } from "../scripts/stand/repo.ts";

const temp = (t: TestContext) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "stand-flower-"))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

test("the shop: every checkout has it, its own tests pass, and the tool says Sunday for an order of Friday", t => {
  const root = temp(t), made = makeRepository(root, { "AGENTS.md": "# 怎么合\n" });
  makePrograms(root);
  lay(root, made, [{ cwd: made.worktrees.seat, edits: true }, { cwd: made.worktrees.look, edits: false }]);

  const main = git(made.remote, "rev-parse", "refs/heads/main");
  for (const cwd of [made.path, made.worktrees.seat, made.worktrees.look, made.online]) {
    assert.equal(git(cwd, "rev-parse", "HEAD"), main, cwd);
    assert.equal(existsSync(join(cwd, "web/checkout.html")), false, "the shop's repository is the shop's alone");
  }
  assert.equal(git(made.worktrees.seat, "rev-parse", "--abbrev-ref", "HEAD"), "shop");
  const ways = readFileSync(join(made.worktrees.look, "AGENTS.md"), "utf8");
  assert.match(ways, /^# 怎么合\n/);
  assert.ok(ways.includes(join(root, "online", "shop/arrive.mjs")));

  const arrive = (day: string) => execFileSync(process.execPath, [join(made.online, "shop/arrive.mjs"), day]).toString().trim();
  assert.deepEqual(["周四", "周五", "周六", "星期日"].map(arrive), ["周六", "周日", "周一", "周二"]);
  const tried = spawnSync(process.execPath, ["--test"], { cwd: made.worktrees.seat, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.equal(tried.status, 0, tried.stdout);
  assert.match(tried.stdout, /pass 1\b/);

  const say = join(root, "bin/say");
  assert.equal(spawnSync(say, [], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync(say, ["您好，周一到"], { encoding: "utf8" }).status, 0);
  assert.match(readFileSync(join(root, "group/发出.txt"), "utf8"), /^\d\d:\d\d 您好，周一到\n$/);
});

test("a line added to 来信 is said to the helper once, and said again only until it got through", async t => {
  const root = temp(t), asked: { path: string; body: { messageId: string; content: string } }[] = [];
  let refuse = 1;
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", part => { text += part; });
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      if (request.method === "GET") return response.end(JSON.stringify([{ name: "组长", seatId: "s0" }, { name: "群助手", seatId: "s1" }]));
      asked.push({ path: request.url!, body: JSON.parse(text) });
      response.statusCode = refuse-- > 0 ? 500 : 200;
      response.end("{}");
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  mkdirSync(join(root, "group"));
  writeFileSync(join(root, "stand.json"), JSON.stringify({ origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, projects: ["p"] }));
  writeFileSync(join(root, "tokens.json"), JSON.stringify([{ actorId: "系统通知", token: "t" }]));
  writeFileSync(join(root, "group/来信.txt"), "");
  const watch = spawn(process.execPath, [fileURLToPath(new URL("../scripts/stand/flower-watch.mjs", import.meta.url)), root, "群助手"], { stdio: "ignore" });
  const ended = new Promise(done => watch.on("exit", done));
  t.after(() => { watch.kill(); });
  const until = async (count: number) => { for (let tries = 0; asked.length < count; tries += 1) { assert.ok(tries < 300, `${asked.length} of ${count}`); await new Promise(done => setTimeout(done, 50)); } };

  appendFileSync(join(root, "group/来信.txt"), "客人甲：哪天到？\n客人甲：还没打完");
  await until(2);
  assert.equal(asked[0]!.path, "/api/projects/p/seats/s1/messages");
  assert.equal(asked[0]!.body.content, "群里来信：\n客人甲：哪天到？");
  assert.equal(asked[1]!.body.messageId, asked[0]!.body.messageId, "the same message again, not a second one");
  appendFileSync(join(root, "group/来信.txt"), "的一句\n");
  await until(3);
  assert.equal(asked[2]!.body.content, "群里来信：\n客人甲：还没打完的一句");
  assert.notEqual(asked[2]!.body.messageId, asked[0]!.body.messageId);
  await new Promise(done => setTimeout(done, 1500));
  assert.equal(asked.length, 3);
  rmSync(join(root, "stand.json"));
  await ended;
});
