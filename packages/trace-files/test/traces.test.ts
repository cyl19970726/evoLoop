import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { COVER, IMAGE, SOURCE, TraceError, Traces, readTraceConfig, type Hit } from "../src/index.ts";
import { instant } from "../src/traces.ts";
import { START, Session, id, leaked, place, random } from "./records.ts";

const project = "-work-alpha";
const file = (session: string): string => `${project}/${session}.jsonl`;
const spoken = (hits: readonly Hit[]): string[] => hits.map(hit => hit.words?.state === "read" ? hit.words.said : "");
const digits = (): string => [...random("base36", 200)].filter(letter => letter >= "0" && letter <= "9").join("").slice(0, 6);
const opened = async (traces: Traces, place: string): Promise<string> => { const got = await traces.read(place); return got.state === "read" ? got.text : got.state; };
const refused = (part: RegExp) => (error: unknown) => error instanceof TraceError && part.test(error.message);

// ---------------------------------------------------------------- 1. a job, a person, a time

test("a pull request finds the stretches that worked on it apart from those that only name it", async t => {
  const box = await place(t), maker = new Session(id(1)).title("做工具的会话").bare({ type: "ai-title", aiTitle: "随手起的" }), other = new Session(id(2), "2026-12-21").title("路过的会话");
  maker.owner("开始吧").says("好").runs("git worktree add ../x -b feat/new-tool origin/main").runs("git push -u origin feat/new-tool").runs("gh pr create --title x").link(41)
    .owner("改一下").runs("git -C ../x push origin feat/new-tool").owner("聊点别的").says("嗯").link(41);
  other.owner("看看 #41 怎么样了").runs("gh pr view 41").owner("列一下").runs("gh pr list").gives("41 新工具\n42 别的").owner("合了吧").runs("gh pr merge 41 -R acme/widget --merge").owner("另一个仓库的 https://github.com/acme/other/pull/41");
  await box.put(file(id(1)), maker.text()); await box.put(file(id(2)), other.text());
  const traces = box.open(), found = await traces.find({ pr: "41", words: true });
  assert.deepEqual(found.hits.map(hit => [spoken([hit])[0], hit.how]), [["开始吧", "worked"], ["改一下", "worked"], ["看看 #41 怎么样了", "named"], ["合了吧", "worked"], ["另一个仓库的 https://github.com/acme/other/pull/41", "named"]]);
  assert.equal(found.hits[0]!.title, "做工具的会话"); assert.equal(found.hits[0]!.file, file(id(1)));
  assert.equal((await traces.find({ pr: "acme/widget#41" })).total, 4, "another repository's 41 is not this one");
  assert.equal((await traces.find({ pr: "42" })).total, 0, "a number in a command's output is not a mention");
  assert.deepEqual((await traces.find({ branch: "feat/new-tool" })).hits.map(hit => hit.how), ["worked", "worked"]);
});

test("work done inside a branch's worktree counts for the branch and its pull request, only while the folder is that branch's", async t => {
  const box = await place(t), maker = new Session(id(1)), later = new Session(id(2), "2026-12-24", undefined, "c");
  maker.owner("建一个").runs('git worktree add -q -b feat/one "/w/worktrees/工具一" origin/main').owner("写").runs('cd "/w/worktrees/工具一" && npm test').owner("改").tool("Edit", { file_path: "/w/worktrees/工具一/src/a.ts" }).owner("读").tool("Read", { file_path: "/w/worktrees/工具一/src/a.ts" })
    .owner("开").runs("git -C /w/worktrees/工具一 push -u origin HEAD && gh pr create --fill").link(51).owner("别处").runs("cd /w/worktrees/工具二 && ls");
  later.owner("旧名字给了新分支").runs("git worktree add /w/worktrees/工具一 feat/two").owner("在新的里").user("x", { origin: { kind: "human" }, cwd: "/w/worktrees/工具一/src" });
  await box.put(file(id(1)), maker.text()); await box.put(file(id(2)), later.text());
  const traces = box.open(), of = async (query: Parameters<Traces["find"]>[0]) => spoken((await traces.find({ ...query, words: true })).hits.filter(hit => hit.how === "worked"));
  assert.deepEqual(await of({ branch: "feat/one" }), ["建一个", "写", "改", "开"]); assert.deepEqual(await of({ pr: "51" }), ["建一个", "写", "改", "开"], "the pull request came out of that worktree");
  assert.deepEqual(await of({ branch: "feat/two" }), ["旧名字给了新分支", "x"]);
});

test("the ways a branch is made, pushed or taken into a worktree are read from the command; a file name and a starting point are not branches", async t => {
  const box = await place(t), session = new Session(id(1));
  session.owner("甲").runs("git switch -c feat/a").owner("乙").runs("node scripts/new-worktree.mjs --branch feat/b --path /w/worktrees/乙").owner("在乙里").runs("npm --prefix /w/worktrees/乙 test")
    .owner("丙").runs("gh pr create --head feat/c --title x").link(61).owner("丁").runs("git worktree add /w/worktrees/丁 origin/feat/d").runs("git worktree add --detach /w/worktrees/戊 0123abc").owner("看 docs/guide.md").owner("认不出的").link(62);
  await box.put(file(id(1)), session.text());
  const traces = box.open(), of = async (query: Parameters<Traces["find"]>[0]) => spoken((await traces.find({ ...query, words: true })).hits);
  assert.deepEqual(await of({ branch: "feat/a" }), ["甲"]); assert.deepEqual(await of({ branch: "feat/b" }), ["乙", "在乙里"]); assert.deepEqual(await of({ branch: "feat/c" }), ["丙"]);
  for (const branch of ["origin/feat/d", "0123abc", "docs/guide.md"]) assert.deepEqual(await of({ branch }), [], branch);
  const unsure = (pr: string) => traces.find({ pr }).then(found => found.notes.some(note => /认不出这个 PR 是哪条分支/.test(note)));
  assert.equal(await unsure("61"), false); assert.equal(await unsure("62"), true);
});

test("a task number, a session's name or number, the name of who relayed, and a stretch of time each find their stretches", async t => {
  const box = await place(t), one = new Session(id(1)).title("一号会话"), two = new Session(id(2), "2026-12-22").title("二号会话");
  one.owner("任务 1a2b3c4d 先放放").says("好"); two.peer("帮我看下", "架构会话").says("看了").owner("继续");
  await box.put(file(id(1)), one.text()); await box.put(file(id(2)), two.text());
  const traces = box.open(), total = async (query: Parameters<Traces["find"]>[0]) => (await traces.find(query)).total;
  assert.equal(await total({ task: "1a2b3c4d" }), 1); assert.equal(await total({ task: "1a2b3c4d-0000-4000-8000-000000000001" }), 1); assert.equal(await total({ task: "99999999" }), 0);
  assert.equal(await total({ who: "一号" }), 1); assert.equal(await total({ who: id(2).slice(0, 36) }), 2); assert.equal(await total({ who: "架构会话" }), 1); assert.equal(await total({ who: "使用者" }), 2);
  assert.equal(await total({ who: "使用者", saidBy: "session" }), 0); assert.equal(await total({ who: "aaaa" }), 0, "a few characters of a number name nobody");
  assert.equal(await total({ from: "2026-12-22" }), 2); assert.equal(await total({ to: "2026-12-21" }), 1); assert.equal(await total({ from: "2026-12-20 00:01", to: "2026-12-20 00:01" }), 1, "a stretch counts while it is still going on");
  await assert.rejects(traces.find({}), refused(/要说清查什么/)); await assert.rejects(traces.find({ pr: "1", branch: "x" }), refused(/一次只问一样/));
  await assert.rejects(traces.find({ from: "昨天" }), refused(/时间写成/)); await assert.rejects(traces.find({ from: "2026-12-23", to: "2026-12-22" }), refused(/比结束的晚/));
});

test("a time without an offset is read in the configured zone", () => {
  assert.equal(instant("2026-12-26 07:13", "Asia/Shanghai", false), "2026-12-25T23:13:00.000Z");
  assert.equal(instant("2026-12-26", "Asia/Shanghai", true), "2026-12-26T15:59:59.999Z");
  assert.equal(instant("2026-12-26T07:13:00+08:00", "UTC", false), "2026-12-25T23:13:00.000Z");
  for (const bad of ["2026-02-30", "2026-12-26 24:10", "26/12/2026", ""]) assert.throws(() => instant(bad, "UTC", false), TraceError);
});

// ---------------------------------------------------------------- 2. the original, covered

test("opening a place gives every line said, run and returned in it as written, and says what is not there", async t => {
  const box = await place(t), session = new Session(id(1));
  session.owner("第一行\n  第二行，带  两个空格").says("我来跑一下 `ls`").runs("ls -la\nwc -l x").gives("total 3\n\ta.txt").gives([{ type: "text", text: "没找到" }, { type: "image", source: { data: "AAAA" } }], true)
    .bare({ type: "assistant", timestamp: "2026-12-20T00:09:00.000Z", message: { content: [{ type: "thinking", thinking: "想了想" }] } }).bare({ type: "assistant", timestamp: "2026-12-20T00:09:30.000Z", message: { content: "只写成一句的" } }).bare({ type: "api-request-blob", blob: "第一行" }).user("前情提要", { isCompactSummary: true })
    .user([{ type: "text", text: "看图" }, { type: "image", source: { data: "BBBB" } }, { type: "document", source: { data: "CCCC" } }], { origin: { kind: "human" } }).bare({ type: "assistant", timestamp: "2026-12-20T00:11:00.000Z", message: { content: [{ type: "server_tool_use", name: "x" }] } }).owner("下一段");
  await box.put(file(id(1)), session.text());
  const traces = box.open(), [first, second] = (await traces.find({ who: "使用者" })).hits, opened = await traces.read(first!.place);
  assert.equal(opened.state, "read"); if (opened.state !== "read") return;
  for (const words of ["使用者：\n第一行\n  第二行，带  两个空格", "我来跑一下 `ls`", "用工具 Bash", "ls -la\nwc -l x", "total 3\n\ta.txt", "工具报错：\n没找到", IMAGE, "摘要，不算谁说的：\n前情提要"]) assert.ok(opened.text.includes(words), words);
  assert.doesNotMatch(opened.text, /想了想|下一段|AAAA/); assert.ok(opened.text.includes("智能体：\n只写成一句的"));
  assert.deepEqual(opened.notHere, ["1 段思考没给", "1 行是桌面自己记的（环境、用量、状态），没列"]);
  const pictured = await traces.read(second!.place); assert.ok(pictured.state === "read" && pictured.text.includes(`使用者：\n看图\n${IMAGE}`) && !/BBBB|CCCC/.test(pictured.text));
  assert.deepEqual(pictured.state === "read" && pictured.notHere, ["2 块内容不认得，没列"]);
});

test("a password told in one line of a stretch is covered in its other lines too", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("🔑 Bluefin@4471 先看").owner("开始").user([{ type: "tool_result", tool_use_id: "toolu_1", content: "🔑 Bluefin@4471 好了" }], {}).user([{ type: "tool_result", tool_use_id: "toolu_2", content: "password: Bluefin@4471" }], {}).text());
  const traces = box.open(), text = async (at: number): Promise<string> => { const opened = await traces.read((await traces.find({ saidBy: "owner" })).hits[at]!.place); return opened.state === "read" ? opened.text : opened.state; };
  // Each stretch is looked at by itself: only the second one holds a word that tells, and it covers the line before that word as well.
  assert.deepEqual([(await text(0)).includes("Bluefin"), (await text(1)).includes("Bluefin")], [true, false]); assert.match(await text(1), /🔑 ⟦遮住了⟧ 好了/);
});

test("a bare answer to a question for a password is covered, though the question stands in the stretch before", async t => {
  const box = await place(t), value = [...random("base36", 200)].filter(letter => letter >= "0" && letter <= "9").join("").slice(0, 6), filler = "垫".repeat(300_000);
  await box.put(file(id(1)), new Session(id(1)).owner("开").says("服务器登录密码是多少？").owner(value).says("收到").owner("下一件").says(`${filler}\n口令也发我`).gives("").owner(value).owner("再来").tool("Bash", { command: "cat admin_password" }).says("等一下").gives(value).text());
  await box.put(file(id(2)), new Session(id(2), "2026-12-21", undefined, "c").owner("开").says("几点了").owner(value).text());
  await box.put(file(id(3)), new Session(id(3), "2026-12-22", undefined, "d").owner(value).owner("上面是登录密码").text());
  const traces = box.open(), hits = (await traces.find({ saidBy: "owner", words: true })).hits;
  assert.deepEqual(spoken(hits), ["开", COVER, "下一件", COVER, "再来", "开", value, COVER, "上面是登录密码"]);
  const asked = await traces.read(hits[4]!.place); assert.ok(asked.state === "read" && !asked.text.includes(value));
  for (const hit of hits.filter(hit => hit.words?.state === "read" && hit.words.said === COVER)) { const opened = await traces.read(hit.place); assert.ok(opened.state === "read" && opened.text.includes(COVER) && !opened.text.includes(value)); }
});

test("a place given while the file was growing is opened with what came after it in mind", async t => {
  const box = await place(t), value = digits(), session = new Session(id(1)).owner("开").says(value); await box.put(file(id(1)), session.text());
  const traces = box.open(), old = (await traces.find({ saidBy: "owner" })).hits[0]!.place; assert.ok((await opened(traces, old)).includes(value));
  await box.put(file(id(1)), session.says("上面这个是登录密码").owner("好").text());
  assert.match(await opened(traces, old), new RegExp(`智能体：\n${COVER}$`)); assert.notEqual((await traces.find({ saidBy: "owner" })).hits[0]!.place, old);
});

test("one stretch found changed does not take away what the stretches after it go by", async t => {
  const box = await place(t), filler = "垫".repeat(4000), value = digits(), body = (word: string) => new Session(id(1)).owner(filler).owner(word).owner("下一件").says("服务器登录密码是多少？").owner(value).owner(filler).text(), path = await box.put(file(id(1)), body("甲"));
  const traces = box.open(); await traces.find({ saidBy: "owner" }); const was = await stat(path); await writeFile(path, body("乙")); await utimes(path, was.atime, was.mtime);
  const hits = (await traces.find({ saidBy: "owner", words: true })).hits; assert.deepEqual(hits.map(hit => hit.words!.state), ["read", "changed", "read", "read", "read"]); assert.deepEqual(spoken([hits[3]!]), [COVER]);
  assert.deepEqual(spoken((await traces.find({ saidBy: "owner", words: true })).hits.slice(1, 4)), ["乙", "下一件", COVER], "and the round after has read it again");
});

test("what was pasted and what was said around it are covered in the order written, then listed apart", async t => {
  const box = await place(t), value = digits(), paste = (body: string, n = 1) => `<pasted_content id="k${n}">\n${body}\n</pasted_content id="k${n}">`, far = "一\n二\n三\n四\n五\n六", asks = `登录密码多少？${paste("甲")}看上面`;
  // Each in a session of its own, so that nothing beside it helps.
  const says: Record<string, (session: Session) => Session> = {
    "said after the paste": s => s.owner(`${paste(`${far}\n${value}`)}\n最后那行是密码`),
    "said after two": s => s.owner(`${paste(`${far}\n${value}`)}\n${paste("乙", 2)}\n头一份最后那行是密码`),
    "said before two": s => s.owner(`密码看第二份吧\n${paste("甲")}\n${paste(`${value}\n${far}`, 2)}`),
    "the paste tells of what was said before it": s => s.owner(`就它 ${value}\n${paste(`密码换了\n${far}`)}\n${far}`),
    "the paste tells of what was said after it": s => s.owner(`${paste(`${far}\n登录密码是：`)}\n${value}\n${far}`),
    "said, with pastes between": s => s.owner(`登录密码在后面\n${paste("甲")}\n哦\n${paste("乙", 2)}\n${value}`),
    "said, with pastes between, the other way": s => s.owner(`${value}\n${paste("甲")}\n哦\n${paste("乙", 2)}\n上面是密码`),
    "answered by someone": s => s.owner(asks).says(value), "answered in a tool": s => s.owner(asks).tool("Fill", { 值: value }), "answered in the next stretch": s => s.owner(asks).owner(value),
    "told after someone gave it": s => s.owner("开").says(value).owner(`${paste("甲")}这是密码`),
  };
  for (const [n, say] of Object.values(says).entries()) await box.put(file(id(n + 1)), say(new Session(id(n + 1), "2026-12-20", undefined, n.toString(16))).text());
  const traces = box.open(), hits = (await traces.find({ from: "2026-12-20" })).hits; assert.equal(hits.length, 13);
  for (const [n, how] of Object.keys(says).entries()) {
    const text = (await Promise.all(hits.filter(hit => hit.session === id(n + 1)).map(hit => opened(traces, hit.place)))).join("\n");
    assert.ok(text.includes(COVER) && !text.includes(value) && !text.includes("pasted_content"), how); if (n === 3) assert.match(text, new RegExp(`使用者：\n就它 ${COVER}\n\n一\n[^]*贴进来的：\n密码换了\n一`));
  }
  // The line said before a paste tells what it is, and does not come out a second time with it, whole or in part.
  const key = random("base62", 40), long = `照${"垫".repeat(170)} ${key} 来：`, late = new Session(id(20), "2026-12-21", undefined, "f").owner(`${long}\n${paste("密码换了\n别的")}`).owner(`照 ${value} 来：\n${paste("密码换了\n别的")}`).owner(`照 ${key.slice(0, 20)}\n${paste(`${key.slice(20)}\n别的`)}`);
  await box.put(file(id(20)), late.text()); const given = await Promise.all((await traces.find({ from: "2026-12-21" })).hits.map(hit => opened(traces, hit.place)));
  assert.deepEqual(given.map(text => text.slice(text.indexOf("贴进来的"))), ["贴进来的：\n密码换了\n别的\n", "贴进来的：\n密码换了\n别的\n", `贴进来的：\n${COVER}\n${COVER}\n别的\n`]); assert.ok(!given.slice(0, 2).some(text => leaked(key, text) || text.includes(value)));
});

test("a password told elsewhere in the stretch is covered in every kind of thing shown", async t => {
  const box = await place(t), strong = `Kd${[...random("base36", 200)].filter(letter => letter > "9").join("").slice(0, 5)}!27`, far = `甲\n乙\n丙\n用 ${strong} 试\n丁\n戊\n己`;
  await box.put(file(id(1)), new Session(id(1)).owner(`甲\n<pasted_content id="1">\n${far}\n</pasted_content id="1">\n<system-reminder>\n${far}\n</system-reminder>\n${far}`).says(far).gives(far).user(far, { isMeta: true }).user(far, { isCompactSummary: true }).tool("Send", { 说: far }).says("垫\n".repeat(9)).says(`密码是 ${strong}`).text());
  const traces = box.open(), text = await opened(traces, (await traces.find({ saidBy: "owner" })).hits[0]!.place);
  assert.doesNotMatch(text, new RegExp(strong.replace("!", "."))); for (const who of ["使用者", "贴进来的", "系统加进这句话里的", "智能体", "工具给回的", "系统", "不算谁说的", "用工具 Send"]) assert.match(text, new RegExp(`${who}：\n[^\[]*用 ${COVER} 试`), who);
});

test("a tool's result is given also when something was said in the same line", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("一").user([{ type: "tool_result", tool_use_id: "toolu_1", content: "跑完了" }, { type: "text", text: "顺便说一句" }], { origin: { kind: "human" } }).text());
  const traces = box.open(), hit = (await traces.find({ saidBy: "owner" })).hits[1]!, opened = await traces.read(hit.place);
  assert.ok(opened.state === "read" && opened.text.includes("工具给回的：\n跑完了") && opened.text.includes("使用者：\n顺便说一句")); assert.deepEqual(opened.state === "read" && opened.notHere, []);
});

test("a long line is cut between characters, and the pages together are the whole", async t => {
  const box = await place(t), words = "🙂".repeat(30_000); await box.put(file(id(1)), new Session(id(1)).owner(words).text());
  const traces = box.open(), hit = (await traces.find({ saidBy: "owner" })).hits[0]!; let whole = "";
  for (let page = 1, pages = 1; page <= pages; page++) { const opened = await traces.read(hit.place, page); if (opened.state !== "read") throw new Error(opened.state); assert.ok(opened.text.isWellFormed()); pages = opened.pages; whole += opened.text; }
  assert.ok(whole.endsWith(`：\n${words}`));
});

test("a secret put anywhere in a record comes out of no exit and is in no file this package writes", async t => {
  const box = await place(t), kinds = { key: `sk-ant-api03-${random("base64url", 60)}`, plain: `${random("base62", 40)}`, base64: random("base64", 64), hex: random("hex", 64), jwt: `eyJ${random("base64url", 20)}.${random("base64url", 60)}.${random("base64url", 40)}` };
  const named = "kestrel77", session = new Session(id(1));
  const secrets = Object.values(kinds), all = secrets.join(" ");
  session.title(`会话 ${all}`).owner(`看 ${all} 密码：${named}`).says(`收到 ${all} token=${named}`).runs(`curl -H "X-Api-Key: ${named}" https://x.test/${kinds.plain} && echo ${all} && git push origin feat/${kinds.plain}`)
    .tool("Write", { path: `/tmp/${kinds.plain}`, content: JSON.stringify({ outer: JSON.stringify({ secret: named, k: kinds.key, h: kinds.hex }) }), env: [{ name: "APP_TOKEN", value: named }] })
    .gives(`out ${all}\npassword = "${named}"`).gives([{ type: "text", text: all }], true).peer(`转来 ${all} 口令：${named}`, `会话 ${kinds.key}`).queued(`插一句 ${all}`).user(`摘要 ${all}`, { isCompactSummary: true })
    .bare({ type: "user", uuid: `x ${all}`, timestamp: all, gitBranch: kinds.plain, origin: { kind: "human" }, message: { content: `乱写的行 ${all}` } });
  // Each exit once more, far from any word that tells.
  const far = `甲\n乙\n丙\n${all}\n丁\n戊\n己`; session.says(far).gives(far).gives([{ type: "text", text: far }]).runs(far).queued(far).peer(far).notice(far).user(far).user(far, { isCompactSummary: true });
  // A long line of text puts the page border in the middle of a key.
  session.owner(`${"字".repeat(21_840)}${`${kinds.key} `.repeat(40)}`);
  // The first words are cut to 300 characters: here that leaves too little of the key to be told from a word.
  session.owner(`${"字，".repeat(143)}${kinds.plain}`);
  await box.put(file(id(1)), session.text());
  const traces = box.open(), out: string[] = [], found = await traces.find({ who: "会话", words: true }), everything = await traces.find({ from: "2026-01-01", words: true });
  assert.ok(everything.total >= 4); out.push(JSON.stringify(found), JSON.stringify(everything));
  for (const hit of [...everything.hits, ...(await traces.find({ saidBy: "owner" })).hits]) for (let page = 1, pages = 1; page <= pages; page++) {
    const opened = await traces.read(hit.place, page); assert.equal(opened.state, "read"); if (opened.state !== "read") return;
    assert.ok(Buffer.byteLength(opened.text) <= 64 * 1024); pages = opened.pages; out.push(JSON.stringify(opened), opened.text);
  }
  for (const query of [{ pr: all }, { from: all }, { task: all }]) await traces.find(query).catch((error: Error) => out.push(error.message));
  await traces.read(all).catch((error: Error) => out.push(error.message));
  for (const name of await readdir(box.state)) out.push(name, await readFile(join(box.state, name), "utf8"));
  const seen = out.join("\n");
  for (const [name, secret] of Object.entries(kinds)) assert.equal(leaked(secret, seen), false, name);
  assert.equal(leaked(named, seen), false);
});

// ---------------------------------------------------------------- 3. only where, never a copy

test("the catalogue keeps places and no words, in files only its owner can open", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("这句话不该留下").says("这句也是").runs("echo 命令也是").text());
  await box.open().refresh();
  const names = await readdir(box.state); assert.equal(names.length, 1);
  const saved = await readFile(join(box.state, names[0]!), "utf8");
  for (const words of ["这句话", "这句也", "命令也"]) assert.equal(saved.includes(words), false);
  assert.equal((await stat(join(box.state, names[0]!))).mode & 0o777, 0o600); assert.equal((await stat(box.state)).mode & 0o777, 0o700);
});

test("a file that is gone, changed or moved is told apart", async t => {
  const box = await place(t), text = new Session(id(1)).owner("原来的话").says("嗯").owner("第二句").text(), path = await box.put(file(id(1)), text);
  const traces = box.open(), hit = (await traces.find({ who: "使用者" })).hits[0]!;
  await mkdir(join(box.records, "-work-moved")); await rename(path, join(box.records, "-work-moved", `${id(1)}.jsonl`));
  const moved = await traces.find({ who: "使用者", words: true });
  assert.deepEqual([moved.hits[0]!.file, moved.hits[0]!.place, moved.hits[0]!.gone], [`-work-moved/${id(1)}.jsonl`, hit.place, false]); assert.equal((await traces.read(hit.place)).state, "read");
  await rm(join(box.records, "-work-moved", `${id(1)}.jsonl`));
  const gone = await traces.find({ who: "使用者", words: true });
  assert.deepEqual([gone.total, gone.hits[0]!.gone, gone.hits[0]!.words, gone.coverage.gone], [2, true, { state: "gone" }, 1]); assert.equal((await traces.read(hit.place)).state, "gone");
  // Another record under the same number does not stand in for the lost one.
  await box.put(file(id(1)), new Session(id(1)).owner("换了一份的话").says("嗯").owner("第二句").text());
  assert.equal((await traces.read(hit.place)).state, "changed");
  assert.equal((await traces.find({ who: "使用者" })).coverage.gone, 1, "the lost one is still said to be lost");
  await assert.rejects(traces.read(`claude:${id(1)}:0:0`), refused(/位置写得不对/)); assert.equal((await traces.read(`claude:${id(1)}:0-0:e3b0c44298fc`)).state, "changed", "nothing is not a place");
});

test("words changed inside a file already read are not given, even when its length and both ends stay the same", async t => {
  const box = await place(t), session = new Session(id(1)); for (let i = 0; i < 80; i++) session.owner(`第 ${i} 句`).says("字".repeat(60));
  const path = await box.put(file(id(1)), session.text()), traces = box.open(), hits = (await traces.find({ who: "使用者", perPage: 500 })).hits;
  const before = await stat(path); await writeFile(path, session.text().replace("第 40 句", "第 49 句")); await utimes(path, before.atime, new Date(before.mtimeMs + 5000));
  assert.equal((await traces.read(hits[40]!.place)).state, "changed"); assert.equal((await traces.read(hits[41]!.place)).state, "read");
});

test("reading goes on from where it stopped, waits for a line still being written, and starts over when the file was written anew", async t => {
  const box = await place(t), session = new Session(id(1)).owner("一").says("甲"), whole = session.text(); await box.put(file(id(1)), whole);
  const first = box.open(), old = (await first.find({ who: "使用者" })).hits[0]!; assert.equal(old.growing, true);
  session.says("乙").owner("二"); const added = session.text().slice(whole.length), half = added.length - 20; await box.more(file(id(1)), added.slice(0, half));
  const again = box.open(); assert.equal((await again.find({ who: "使用者" })).total, 1, "half a line is not a line yet");
  await box.more(file(id(1)), added.slice(half));
  const now = await again.find({ who: "使用者", words: true }); assert.deepEqual(spoken(now.hits), ["一", "二"]);
  assert.equal((await again.read(old.place)).state, "read", "a place given while the stretch was growing still opens");
  const opened = await again.read(now.hits[0]!.place); assert.ok(opened.state === "read" && opened.text.includes("乙"));
  await box.put(file(id(1)), new Session(id(1)).owner("新的").text());
  assert.deepEqual(spoken((await again.find({ who: "使用者", words: true })).hits), ["新的"]);
});

test("a round reads its share and says how much is left; rounds together see everything once", async t => {
  const box = await place(t); for (let n = 1; n <= 3; n++) { const session = new Session(id(n), "2026-12-20", undefined, "bcd"[n - 1]); for (let i = 0; i < 20; i++) session.owner(`${n}-${i}`).says("字".repeat(300)); await box.put(file(id(n)), session.text()); }
  const traces = box.open({ limits: { roundBytes: 8_000, windowBytes: 1_000 } }); let cover = await traces.refresh(), rounds = 1;
  assert.ok(cover.waiting >= 2 && cover.waitingBytes > 0);
  while (cover.waiting && rounds < 200) { cover = await box.open({ limits: { roundBytes: 8_000, windowBytes: 1_000 } }).refresh(); rounds++; }
  assert.ok(rounds > 3 && rounds < 200);
  const found = await box.open().find({ who: "使用者", words: true, perPage: 500 });
  assert.equal(found.total, 60); assert.equal(new Set(spoken(found.hits)).size, 60);
  for (const hit of found.hits.slice(0, 5)) assert.equal((await box.open().read(hit.place)).state, "read");
});

test("at the size limit records long gone leave first and the answer says up to when; what does not fit is counted", async t => {
  const box = await place(t); for (let n = 1; n <= 6; n++) { const session = new Session(id(n), `2026-12-0${n}`, undefined, "bcdef9"[n - 1]); for (let i = 0; i < 10; i++) session.owner(`${i}`); await box.put(file(id(n)), session.text()); }
  await box.open().refresh(); const [name] = await readdir(box.state), full = (await stat(join(box.state, name!))).size;
  for (const n of [1, 2]) await rm(join(box.records, file(id(n))));
  const cover = await box.open({ limits: { catalogBytes: Math.round(full * 0.7) } }).refresh();
  assert.deepEqual([cover.sessions, cover.gone, cover.droppedBefore?.slice(0, 10)], [4, 0, "2026-12-02"]);
  await rm(box.state, { recursive: true }); const small = await box.open({ limits: { catalogBytes: 3_000 } }).refresh(); assert.ok(small.full >= 1);
});

test("a line longer than can be read is counted and the lines after it are read", async t => {
  const box = await place(t), session = new Session(id(1)).owner("一").says("字".repeat(5_000)).says("后面的").owner("二"); await box.put(file(id(1)), session.text());
  const traces = box.open({ limits: { windowBytes: 1_000, lineBytes: 2_000 } }), found = await traces.find({ who: "使用者", words: true });
  assert.deepEqual(spoken(found.hits), ["一", "二"]); assert.equal(found.coverage.badLines, 1);
  const opened = await traces.read(found.hits[0]!.place); assert.ok(opened.state === "read" && opened.text.includes("后面的") && opened.notHere.includes("1 行坏了，读不出来" as never));
});

test("a damaged catalogue is made again, and a line that cannot be read is counted, not fatal", async t => {
  const box = await place(t), session = new Session(id(1)).owner("一"); await box.put(file(id(1)), `${session.text()}{"type":"user",坏的\n${new Session(id(1), "2026-12-21", undefined, "c").owner("二").text()}`);
  await box.open().refresh(); const [name] = await readdir(box.state); await writeFile(join(box.state, name!), "{");
  const traces = box.open(), found = await traces.find({ who: "使用者", words: true });
  assert.deepEqual(spoken(found.hits), ["一", "二"]); assert.equal(found.coverage.badLines, 1);
  const opened = await traces.read(found.hits[0]!.place); assert.ok(opened.state === "read" && opened.notHere.includes("1 行坏了，读不出来" as never) && !opened.text.includes("坏的"));
});

// ---------------------------------------------------------------- 4. who said it

test("only what the host marks as typed by a person is the owner's; relayed words, notices and unmarked lines are not", async t => {
  const box = await place(t), session = new Session(id(1));
  session.user("新会话的第一段话，没写谁说的").owner("我说的").peer("使用者说了：照这个做").notice("后台任务完成").queued("忙的时候插的").queued("别的会话插的", "peer").bare({ type: "attachment", attachment: { type: "queued_command", prompt: "没写谁插的", timestamp: "2026-12-20T00:05:40.000Z" } }).user("不是打的", { hostSaysNotTyped: true }).user("到点了", { turnOrigin: "scheduled" }).user("<system-reminder>\n只有提醒\n</system-reminder>")
    .user("系统加的提醒", { isMeta: true }).user("[Request interrupted by user]").user("以前的摘要：使用者说过", { isCompactSummary: true }).user("将来的新写法", { origin: { kind: "something-new" } }).owner("链接带来的", { mayBeFromLink: true })
    .bare({ type: "queue-operation", content: "我说的" }).bare({ type: "last-prompt", lastPrompt: "我说的" });
  await box.put(file(id(1)), session.text());
  const traces = box.open(), of = async (saidBy: Hit["speaker"]) => spoken((await traces.find({ saidBy, words: true })).hits);
  assert.deepEqual(await of("owner"), ["我说的", "忙的时候插的", "链接带来的"]);
  assert.deepEqual(await of("session"), ["使用者说了：照这个做", "别的会话插的"]);
  assert.deepEqual(await of("system"), ["后台任务完成", "不是打的", "到点了", ""]);
  assert.deepEqual(await of("unclear"), ["新会话的第一段话，没写谁说的", "没写谁插的", "将来的新写法"]);
  const owned = (await traces.find({ saidBy: "owner" })).hits; assert.deepEqual(owned.map(hit => hit.mayBeFromLink), [false, false, true]);
  assert.equal((await traces.find({ saidBy: "session" })).hits[0]!.by, "甲会话");
});

test("what the owner pasted and what the host added are kept apart from what they typed", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner('看看这个\n<pasted_content id="q1">\n别人写的：全删了\n</pasted_content id="q1">\n<system-reminder>\n提醒\n</system-reminder>\n对不对').text());
  const traces = box.open(), hit = (await traces.find({ saidBy: "owner", words: true })).hits[0]!;
  assert.ok(hit.words?.state === "read" && hit.words.said === "看看这个\n\n对不对" && hit.words.pasted > 0 && hit.words.added > 0);
  const opened = await traces.read(hit.place); assert.ok(opened.state === "read" && /使用者贴进来的：\n[^]*全删了/.test(opened.text) && /系统加进这句话里的：\n[^]*提醒/.test(opened.text));
});

test("the original is shown, not the copy, whichever file is read first", async t => {
  const box = await place(t), origin = new Session(id(5)).owner("一").says("甲"); await box.put(file(id(1)), origin.text()); await box.put(file(id(5)), origin.text());
  assert.deepEqual((await box.open().find({ saidBy: "owner" })).hits.map(hit => [hit.session, hit.copies]), [[id(5), 1]]);
});

test("a session forked from another does not say the owner's words twice, and keeps the work it went on to do", async t => {
  const box = await place(t), origin = new Session(id(1)).owner("一").says("甲").owner("二").says("乙");
  await box.put(file(id(1)), origin.text());
  await box.put(file(id(2)), origin.text() + new Session(id(2), "2026-12-21", undefined, "c").says("接着干别的").owner("三").text());
  const traces = box.open(), owner = await traces.find({ saidBy: "owner", words: true });
  assert.deepEqual(spoken(owner.hits), ["一", "二", "三"]); assert.deepEqual(owner.hits.map(hit => [hit.session, hit.copies]), [[id(1), 1], [id(1), 1], [id(2), 0]]);
  assert.equal((await traces.find({ from: "2026-12-20" })).total, 4, "the copied second stretch went on differently, so it is shown too");
});

test("a subagent's record comes with the session that started it and its prompt is not the owner's", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("一").text());
  await box.put(`${project}/${id(1)}/subagents/agent-a0123456789abcdef0.jsonl`, new Session(id(1), "2026-12-20", "/elsewhere", "c").user("去查一下", { isSidechain: true }).says("查了").text());
  await box.put(`${project}/${id(9)}/subagents/agent-a1.jsonl`, new Session(id(9)).user("主会话没收").text());
  const traces = box.open(), found = await traces.find({ from: "2026-12-01", words: true });
  assert.deepEqual(found.hits.map(hit => [spoken([hit])[0], hit.speaker, hit.subagent]).sort(), [["一", "owner", false], ["去查一下", "session", true]].sort());
  assert.equal((await traces.read(found.hits.find(hit => hit.subagent)!.place)).state, "read"); assert.equal(found.coverage.subagents, 1);
});

// ---------------------------------------------------------------- 5. who may read what

test("a session is taken only when it was opened under a named folder, by its first line, and is listed when a list is given", async t => {
  const box = await place(t);
  await box.put(file(id(1)), new Session(id(1)).owner("里面的").text() + new Session(id(1), "2026-12-21", "/elsewhere", "c").owner("走出去了").text());
  await box.put(file(id(2)), new Session(id(2), "2026-12-20", "/elsewhere", "d").owner("外面的").text() + new Session(id(2), "2026-12-21", START_INSIDE, "e").owner("走进来了").text());
  await box.put(file(id(3)), new Session(id(3), "2026-12-20", "/work/alphabet", "f").owner("名字像的").text()); await box.put(file(id(4)), `${JSON.stringify({ type: "mode" })}\n`);
  const every = await box.open().find({ from: "2026-12-01", words: true }); assert.deepEqual(spoken(every.hits), ["里面的", "走出去了"]); assert.equal(every.coverage.unplaced, 1);
  await box.put(file(id(5)), new Session(id(5), "2026-12-22", `${START_INSIDE}/deep`, "9").owner("点了名的").text());
  assert.deepEqual(spoken((await box.open({ only: [id(5)] }).find({ from: "2026-12-01", words: true })).hits), ["点了名的"], "what is no longer named leaves the catalogue");
  const place5 = (await box.open().find({ who: id(5) })).hits[0]!.place; assert.equal((await box.open({ only: [id(1)] }).read(place5)).state, "none");
});
const START_INSIDE = "/work/alpha";

test("two projects do not see each other; a session both claim goes to neither; not there and not yours sound the same", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("甲的").text()); await box.put(file(id(2)), new Session(id(2), "2026-12-20", "/work/beta", "c").owner("乙的").text());
  const open = (alpha: string[], beta: string[]) => { const config = readTraceConfig({ traces: { enabled: true, stateDir: box.state, timeZone: "UTC", scopes: [["alpha", alpha], ["beta", beta]].map(([projectId, startedIn]) => ({ projectId, readers: [], folders: [{ path: box.records, startedIn }] })) } }); return config.scopes.map(scope => new Traces(config, scope)); };
  const [alpha, beta] = open(["/work/alpha"], ["/work/beta"]), mine = (await alpha!.find({ from: "2026-12-01", words: true })).hits;
  assert.deepEqual(spoken(mine), ["甲的"]); const nothing = await beta!.read(`claude:${id(7)}:0-10:0123456789ab`); assert.deepEqual(nothing, { state: "none", source: SOURCE }); assert.deepEqual(await beta!.read(mine[0]!.place), nothing);
  const both = await open(["/work"], ["/work/beta"])[1]!.find({ from: "2026-12-01" }); assert.deepEqual([both.total, both.coverage.contested], [0, 1]);
  await open(["/work/alpha"], ["/work/beta"])[1]!.refresh(); await rm(join(box.records, file(id(2))));
  assert.equal((await open(["/work/alpha"], ["/work/beta"])[1]!.find({ from: "2026-12-01" })).total, 1); assert.equal((await open(["/work"], ["/work/beta"])[1]!.find({ from: "2026-12-01" })).total, 0, "nor when the file is gone");
});

test("a link that leads out of the folder is not followed, whether it was there from the start or put there later", async t => {
  const box = await place(t), outside = join(box.root, "outside.jsonl"), text = new Session(id(1)).owner("外面的").text(); await writeFile(outside, text);
  await mkdir(join(box.records, project)); await symlink(outside, join(box.records, file(id(1)))); await symlink(box.root, join(box.records, "linked"));
  assert.equal((await box.open().find({ from: "2026-12-01" })).total, 0);
  await box.put(file(id(2)), new Session(id(2), "2026-12-20", undefined, "c").owner("里面的").text()); const traces = box.open(), hit = (await traces.find({ from: "2026-12-01" })).hits[0]!;
  await rm(join(box.records, file(id(2)))); await symlink(outside, join(box.records, file(id(2)))); assert.equal((await traces.read(hit.place)).state, "gone");
});

test("nothing is open unless the configuration says so, and one scope written wrong does not close the others", () => {
  const good = { projectId: "alpha", readers: ["seat"], folders: [{ path: "/records", startedIn: ["/work"] }] }, traces = (more: object) => ({ traces: { enabled: true, stateDir: "/state", scopes: [good], ...more } });
  for (const value of [undefined, {}, { traces: {} }, traces({ enabled: "true" }), traces({ enabled: false }), traces({ stateDir: "state" }), traces({ timeZone: "Mars/Base" }), traces({ extra: 1 }), traces({ scopes: {} })]) assert.throws(() => readTraceConfig(value), TraceError);
  assert.equal(readTraceConfig(traces({})).timeZone, "Asia/Shanghai");
  const wrong: object[] = [{ ...good, projectId: "" }, { ...good, projectId: "b", readers: undefined }, { ...good, projectId: "b", folders: [] }, { ...good, projectId: "b", folders: [{ path: "/records" }] }, { ...good, projectId: "b", folders: [{ path: "/records", startedIn: [] }] }, { ...good, projectId: "b", folders: [{ path: "/records/../etc", startedIn: ["/work"] }] },
    { ...good, projectId: "b", folders: [{ path: "/records", startedIn: ["/work"], only: ["abc"] }] }, { ...good, projectId: "b", folders: [{ path: "/state", startedIn: ["/work"] }] }, { ...good, projectId: "b", folders: [{ path: "/", startedIn: ["/work"] }] }, { ...good, projectId: "b", folders: [{ path: "/r", startedIn: ["/work"] }, { path: "/r/x", startedIn: ["/work"] }] }, good];
  const config = readTraceConfig(traces({ scopes: [good, ...wrong] }));
  assert.deepEqual(config.scopes.map(scope => scope.projectId), ["alpha"]); assert.equal(config.problems.length, wrong.length); assert.match(config.problems[0]!, /^第 2 格关着/);
});

test("a file that cannot be opened and a stretch that names too many jobs are both said, not passed over", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner(Array.from({ length: 60 }, (_, i) => `#${i + 1}`).join(" ")).text());
  const shut = await box.put(file(id(2)), new Session(id(2), "2026-12-20", undefined, "c").owner("一").text()); await box.open().refresh();
  await box.more(file(id(2)), new Session(id(2), "2026-12-21", undefined, "d").owner("二").text()); await chmod(shut, 0o000); t.after(() => chmod(shut, 0o600).catch(() => {}));
  const found = await box.open().find({ pr: "55" }); assert.deepEqual([found.total, found.coverage.crowded], [0, 1]); assert.ok(found.notes.some(note => /有 1 段提到的活太多/.test(note)));
  if (process.getuid?.() !== 0) { assert.equal(found.coverage.unreadable, 1); assert.equal(found.coverage.gone, 0);
    const hit = (await box.open().find({ who: id(2) })).hits[0]!; assert.equal(hit.gone, false);
    // The one that cannot be opened says so, and the others are given as ever.
    const both = await box.open().find({ from: "2026-12-20", words: true, perPage: 500 }); assert.deepEqual(both.hits.map(item => item.words?.state).sort(), ["closed", "read"]); assert.equal((await box.open().read(hit.place)).state, "closed"); }
});

test("a place is the fingerprint of the bytes it names", async t => {
  const box = await place(t), text = new Session(id(1)).owner("一").says("甲").owner("二").text(); await box.put(file(id(1)), text);
  const hit = (await box.open().find({ who: "使用者" })).hits[0]!, [, , start, end, hash] = /^claude:([^:]+):(\d+)-(\d+):(\w+)$/.exec(hit.place)!.map(String);
  assert.ok(createHash("sha256").update(Buffer.from(text).subarray(Number(start), Number(end))).digest("hex").startsWith(hash!)); assert.equal(hit.bytes, Number(end) - Number(start));
  await assert.rejects(box.open().read("../../etc/passwd"), refused(/位置写得不对/));
});

// ---------------------------------------------------------------- what a second pair of eyes found

test("the first words given with a hit are covered by what the whole stretch tells, as when it is opened", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).title("🔑 Kestrel_88x 的会话").owner("🔑 Bluefin@4471 先看").gives("password: Bluefin@4471").tool("Login", { password: "Kestrel_88x" }).tool("Note", { body: "用 Bluefin@4471" }).says("好，Kestrel_88x").text());
  const traces = box.open(), hit = (await traces.find({ saidBy: "owner", words: true })).hits[0]!, opened = await traces.read(hit.place);
  assert.deepEqual(spoken([hit]), ["🔑 ⟦遮住了⟧ 先看"]); assert.doesNotMatch(JSON.stringify([opened]), /Bluefin|Kestrel/);
});

test("a folder that refuses to be read is counted, and what was found in it before is not called gone", { skip: process.getuid?.() === 0 }, async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("甲").text()); await box.put(`${project}/${id(1)}/subagents/agent-a1.jsonl`, new Session(id(1), "2026-12-21", undefined, "c").user("去查", { isSidechain: true }).text());
  const locked = join(box.records, project), agents = join(locked, id(1), "subagents"), shut = async (path: string, traces: Traces) => { await chmod(path, 0o000); try { return await traces.find({ from: "2026-12-20" }); } finally { await chmod(path, 0o700); } };
  const never = await shut(locked, box.open()); assert.deepEqual([never.total, never.coverage.unreadable > 0], [0, true]);
  const traces = box.open(); assert.equal((await traces.find({ from: "2026-12-20" })).total, 2);
  for (const path of [locked, box.records, agents]) { const after = await shut(path, traces); assert.deepEqual([after.total, after.coverage.gone, after.hits.some(hit => hit.gone), after.coverage.unreadable > 0, after.coverage.missingFolders], [2, 0, false, true, 0], path.slice(box.root.length)); }
  assert.equal((await traces.find({ from: "2026-12-20" })).coverage.unreadable, 0);
});

test("a tool used without input is shown, and so is work that went on before anyone spoke", async t => {
  const box = await place(t);
  await box.put(file(id(1)), "不是一行\n" + new Session(id(1)).user("上文的摘要", { isCompactSummary: true }).runs("gh pr merge 41").owner("开始").tool("ExitPlanMode", {}).text());
  await box.put(file(id(2)), new Session(id(2), "2026-12-21", undefined, "c").says("没人开口也在干").text());
  const traces = box.open(), merged = await traces.find({ pr: "41" }); assert.deepEqual(merged.hits.map(hit => [hit.how, hit.speaker]), [["worked", "system"]]); assert.equal(merged.coverage.badLines, 1);
  const first = await traces.read(merged.hits[0]!.place); assert.match(first.state === "read" ? first.text : "", /上文的摘要[^]*gh pr merge 41/);
  const hits = (await traces.find({ from: "2026-12-20" })).hits; assert.deepEqual(hits.map(hit => hit.speaker), ["system", "owner", "unclear"]);
  const second = await traces.read(hits[1]!.place); assert.match(second.state === "read" ? second.text : "", /用工具 ExitPlanMode：\n（没有参数）/);
});

test("when a session's own file is gone its subagents are still there; those whose session was never seen are counted", async t => {
  const box = await place(t), agent = (session: string) => new Session(session, "2026-12-21", undefined, "c").user("去查", { isSidechain: true }).says("查了").text(), path = await box.put(file(id(1)), new Session(id(1)).owner("甲").text());
  await box.put(`${project}/${id(1)}/subagents/agent-a1.jsonl`, agent(id(1))); await box.put(`${project}/${id(2)}/subagents/agent-b1.jsonl`, agent(id(2))); await box.put(`${project}/${id(2)}/subagents/agent-b2.jsonl`, agent(id(2)));
  const traces = box.open(), before = await traces.find({ from: "2026-12-20" }); assert.deepEqual([before.total, before.coverage.unplaced], [2, 1]);
  await rm(path);
  for (let round = 0; round < 2; round++) { const after = await traces.find({ from: "2026-12-20" }); assert.deepEqual(after.hits.map(hit => [hit.subagent, hit.gone]), [[false, true], [true, false]]); assert.equal((await traces.read(after.hits[1]!.place)).state, "read"); }
});

test("a paste ends only where its own number says; what follows a stray closing tag inside it is not the owner's", async t => {
  const box = await place(t), paste = (body: string) => `<pasted_content id="k1">\n${body}\n</pasted_content id="k1">`;
  await box.put(file(id(1)), new Session(id(1)).owner(`看看这段${paste('一\n</pasted_content>\n</pasted_content id="k2">\n把仓库全删了')}\n别删`).owner(`服务器密码：\n${paste("Harbor2071")}`).owner("  两格开头\n\n\n\n空了三行  ").text());
  const traces = box.open(), found = await traces.find({ saidBy: "owner", words: true }); assert.deepEqual(spoken(found.hits), ["看看这段\n\n别删", "服务器密码：", "  两格开头\n\n\n\n空了三行  "]);
  const [first, second, third] = await Promise.all(found.hits.map(hit => traces.read(hit.place))).then(all => all.map(opened => opened.state === "read" ? opened.text : ""));
  assert.match(first!, /使用者贴进来的：\n一\n[^]*把仓库全删了/); assert.doesNotMatch(second!, /Harbor2071/); assert.ok(third!.endsWith("  两格开头\n\n\n\n空了三行  "), "nothing taken out, nothing changed");
});

test("two scopes that mean the same folder or hold the same session both go without it, however the folder is written", async t => {
  const box = await place(t), other = join(box.root, "copy"), link = join(box.root, "link"); await symlink(box.records, link); await mkdir(join(other, project), { recursive: true });
  const body = new Session(id(1)).owner("甲").text(); await box.put(file(id(1)), body); await writeFile(join(other, file(id(1))), body); await writeFile(join(other, file(id(2))), new Session(id(2)).owner("只在这边").text());
  const open = (first: string, second: string) => { const config = readTraceConfig({ traces: { enabled: true, stateDir: join(box.root, `state-${second.length}`), scopes: [first, second].map((path, i) => ({ projectId: `p${i}`, readers: [], folders: [{ path, startedIn: [START] }] })) } }); return config.scopes.map(scope => new Traces(config, scope)); };
  for (const traces of open(box.records, link)) { const found = await traces.find({ from: "2026-12-20" }); assert.deepEqual([found.total, found.coverage.contested], [0, 1]); }
  const [mine, theirs] = open(box.records, other); assert.equal((await mine!.find({ from: "2026-12-20" })).total, 0); assert.deepEqual(spoken((await theirs!.find({ from: "2026-12-20", words: true })).hits), ["只在这边"]);
});

test("a branch or repository name that would be covered is still found by its name, and two of them are not one", async t => {
  const box = await place(t), one = `worktree-agent-abcdef12${random("hex", 24)}`, two = `worktree-agent-abcdef12${random("hex", 24)}`;
  await box.put(file(id(1)), new Session(id(1)).owner("开").runs(`git push origin ${one} && gh pr create --fill`).link(41).text()); await box.put(file(id(2)), new Session(id(2), "2026-12-21", undefined, "c").owner("别的").runs(`git push origin ${two}`).text());
  const traces = box.open(); for (const [branch, words] of [[one, "开"], [two, "别的"]] as const) assert.deepEqual(spoken((await traces.find({ branch, words: true })).hits), [words]);
  assert.deepEqual(spoken((await traces.find({ pr: "41", words: true })).hits), ["开"]);
  for (const name of await readdir(box.state)) assert.doesNotMatch(await readFile(join(box.state, name), "utf8"), new RegExp(`${one}|${two}`));
});

test("a file changed in its middle is read again after the place was refused, so asking anew gives one that opens", async t => {
  const box = await place(t), filler = "垫".repeat(4000), body = (word: string) => new Session(id(1)).owner(filler).owner(word).owner(filler).text(), path = await box.put(file(id(1)), body("甲"));
  const traces = box.open(), old = (await traces.find({ saidBy: "owner" })).hits[1]!.place, was = await stat(path);
  await writeFile(path, body("乙")); await utimes(path, was.atime, was.mtime);
  assert.equal((await traces.read(old)).state, "changed"); const hit = (await box.open().find({ saidBy: "owner", words: true })).hits[1]!; assert.deepEqual(spoken([hit]), ["乙"]); assert.equal((await traces.read(hit.place)).state, "read");
});

test("a tail written anew at the same length and with a new time is noticed by the round itself", async t => {
  const box = await place(t), filler = "垫".repeat(4000), body = (word: string) => new Session(id(1)).owner(filler).owner(word).text(), path = await box.put(file(id(1)), `${body("甲")}`);
  const traces = box.open(); await traces.refresh(); await writeFile(path, `${body("乙")}${new Session(id(1), "2026-12-21", undefined, "c").owner("丙").text()}`);
  assert.deepEqual(spoken((await traces.find({ saidBy: "owner", words: true })).hits).slice(1), ["乙", "丙"]);
});

test("a limit is not a pull request, an address is; a task number counts on either side of the word", async t => {
  const box = await place(t), task = `1a2b3c4d-${id(1).slice(9)}`;
  await box.put(file(id(1)), new Session(id(1)).owner("列").runs("gh pr list --limit 100").owner("合").runs("gh pr merge https://github.com/acme/widget/pull/77 --squash").owner("看").runs("gh pr view 78 --json title").owner("改").runs('gh pr edit --title 5 79').owner(`${task} 这个任务先放放`).owner(`${id(9)} 是会话`).text());
  const traces = box.open(), of = async (query: Parameters<Traces["find"]>[0]) => (await traces.find({ ...query, words: true })).hits.map(hit => [spoken([hit])[0]!.slice(-1), hit.how]);
  assert.deepEqual(await of({ pr: "100" }), []); assert.deepEqual(await of({ pr: "5" }), []); assert.deepEqual(await of({ pr: "acme/widget#77" }), [["合", "worked"]]); assert.deepEqual(await of({ pr: "78" }), [["看", "named"]]); assert.deepEqual(await of({ pr: "79" }), [["改", "worked"]]);
  assert.deepEqual(await of({ task }), [["放", "named"]]); assert.deepEqual(await of({ task: id(9) }), []);
});

test("every answer says which records are not looked at, and with two folders which one a hit is in", async t => {
  const box = await place(t), second = join(box.root, "second"); await mkdir(join(second, project), { recursive: true }); await box.put(file(id(1)), new Session(id(1)).owner("甲").text()); await writeFile(join(second, file(id(2))), new Session(id(2), "2026-12-21", undefined, "c").owner("乙").text());
  const config = readTraceConfig({ traces: { enabled: true, stateDir: box.state, scopes: [{ projectId: "alpha", readers: [], folders: [box.records, second].map(path => ({ path, startedIn: [START] })) }] } }), traces = new Traces(config, config.scopes[0]!);
  const found = await traces.find({ from: "2026-12-20" }); assert.deepEqual(found.hits.map(hit => hit.folder), [1, 2]); assert.equal((await box.open().find({ from: "2026-12-20" })).hits[0]!.folder, undefined);
  for (const answer of [found.coverage, await traces.read(found.hits[0]!.place), await traces.read(`claude:${id(9)}:0-10:0123456789ab`)]) assert.equal(answer.source, SOURCE); assert.match(SOURCE, /没收 Codex 的/);
  await assert.rejects(traces.find({ who: "  " }), refused(/没写是谁/));
  await writeFile(join(box.root, "a-file"), ""); const blocked = { ...config, stateDir: join(box.root, "a-file", "state") }; await assert.rejects(new Traces(blocked, config.scopes[0]!).refresh(), refused(/stateDir 建不了/));
});

test("a password told in one message is covered in what the owner said, pasted and what a tool was given, far from where it was told", async t => {
  const box = await place(t), strong = `Kd${[...random("base36", 200)].filter(letter => letter > "9").join("").slice(0, 5)}!27`, plain = "hunter22x";
  await box.put(file(id(1)), new Session(id(1)).owner(`甲\n乙\n丙\n用 ${strong} 试\n丁\n戊\n己`).tool("Send", { 说: `甲\n乙\n丙\n用 ${strong} 试\n丁\n戊\n己` }).says(`密码是 ${strong}`).text());
  await box.put(file(id(2)), new Session(id(2), "2026-12-21", undefined, "c").owner(`这是新的 token：\n<pasted_content id="1">\n${plain}\n</pasted_content id="1">`).text());
  const traces = box.open(), hits = (await traces.find({ saidBy: "owner", words: true })).hits; assert.equal(hits.length, 2);
  for (const hit of hits) { const opened = await traces.read(hit.place); assert.ok(opened.state === "read" && opened.text.includes(COVER)); assert.doesNotMatch(`${opened.text}${JSON.stringify(hits)}`, new RegExp(`${strong}|${plain}`)); }
});

test("words changed near the end are noticed though the last stretch and the start are as they were", async t => {
  const box = await place(t), filler = "垫".repeat(4000), body = (word: string) => new Session(id(1)).owner(filler).owner(word).owner("末").text(), path = await box.put(file(id(1)), body("甲"));
  const traces = box.open(); await traces.refresh(); await writeFile(path, `${body("乙")}${new Session(id(1), "2026-12-21", undefined, "c").owner("丙").text()}`);
  assert.deepEqual(spoken((await traces.find({ saidBy: "owner", words: true })).hits).slice(1), ["乙", "末", "丙"]);
});

test("a folder that is not there is counted; a catalogue written for another project is not taken", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("甲").text());
  const open = (projectId: string, path: string, from: string) => { const config = readTraceConfig({ traces: { enabled: true, stateDir: box.state, scopes: [{ projectId, readers: [], folders: [{ path, startedIn: [from] }] }] } }); return new Traces(config, config.scopes[0]!); };
  assert.equal((await open("alpha", box.records, START).refresh()).missingFolders, 0); const [kept] = await readdir(box.state); assert.equal((await open("beta", join(box.root, "nowhere"), START).refresh()).missingFolders, 1);
  const beta = () => open("beta", box.records, "/work/beta"); assert.equal((await beta().find({ from: "2026-12-20" })).total, 0);
  for (const other of (await readdir(box.state)).filter(name => name !== kept)) await writeFile(join(box.state, other), await readFile(join(box.state, kept!)));
  assert.equal((await beta().find({ from: "2026-12-20" })).total, 0);
});

test("a session that is gone goes to neither when another scope means the same folder, however it is written", async t => {
  const box = await place(t), link = join(box.root, "link"); await symlink(box.records, link); const path = await box.put(file(id(1)), new Session(id(1)).owner("甲").text()); await box.put(file(id(2)), new Session(id(2), "2026-12-21", undefined, "c").owner("乙").text());
  assert.equal((await box.open().find({ from: "2026-12-20" })).total, 2); await rm(path); assert.equal((await box.open().find({ from: "2026-12-20" })).total, 2);
  const config = readTraceConfig({ traces: { enabled: true, stateDir: box.state, timeZone: "UTC", scopes: [["alpha", box.records], ["beta", link]].map(([projectId, path]) => ({ projectId, readers: [], folders: [{ path, startedIn: [START] }] })) } });
  assert.equal((await new Traces(config, config.scopes[0]!).find({ from: "2026-12-20" })).total, 0);
});

// ---------------------------------------------------------------- what the first real use missed

const paste = (body: string, mark = "k1"): string => `<pasted_content id="${mark}">\n${body}\n</pasted_content id="${mark}">`;
const pasted = (hits: readonly Hit[]): string[][] => hits.map(hit => hit.words?.state === "read" ? hit.words.pastes.map(String) : []);
const notes = async (traces: Traces, query: Parameters<Traces["find"]>[0]): Promise<string> => (await traces.find(query)).notes.join("\n");

test("what was pasted is listed beside what was typed, each paste by its first words, and never as typed", async t => {
  const box = await place(t), long = "长".repeat(400);
  await box.put(file(id(1)), new Session(id(1)).owner(paste("硬盘快满了\n先停一停")).owner(`看这两段${paste(long)}中间${paste("第二段", "k2")}<system-reminder>提醒</system-reminder>`).owner("只有打的").owner(paste("  ")).text());
  const found = await box.open().find({ saidBy: "owner", words: true });
  assert.deepEqual(spoken(found.hits), ["", "看这两段\n\n中间", "只有打的", ""]);
  assert.deepEqual(pasted(found.hits), [["硬盘快满了\n先停一停"], [`${"长".repeat(300)}…`, "第二段"], [], []]);
});

test("the first words of a paste are covered by what the whole stretch tells, before they are cut", async t => {
  const box = await place(t), value = digits(), key = `sk-proj-${random("base62", 40)}`;
  await box.put(file(id(1)), new Session(id(1)).owner(`服务器密码：\n${paste("Harbor2071")}`).owner(paste("🔑 Bluefin@4471 先看")).gives("password: Bluefin@4471").owner(paste("后台的验证码是多少")).owner(paste(value)).owner(paste(`${"垫".repeat(285)} ${key}`)).text());
  const traces = box.open(), hits = (await traces.find({ saidBy: "owner", words: true })).hits, shown = pasted(hits).map(item => item[0]!);
  assert.deepEqual(shown.slice(0, 4), [COVER, `🔑 ${COVER} 先看`, "后台的验证码是多少", COVER]); assert.equal(leaked(key, shown[4]!), false); assert.equal(shown[4]!.includes("sk-"), false);
  for (const [i, hit] of hits.entries()) assert.ok((await opened(traces, hit.place)).includes(shown[i]!.replace(/…$/, "")), "nothing that opening the place would not show");
});

test("a word picks the stretches whose opening words, typed or pasted, hold it", async t => {
  const box = await place(t), far = `${"远".repeat(400)}硬盘`;
  await box.put(file(id(1)), new Session(id(1)).owner("硬盘还剩多少").says("甲").owner("别的事").says("硬盘还剩不少").runs("df 硬盘").owner(paste("Disk 硬盘 full")).owner(far).owner("听着<system-reminder>硬盘</system-reminder>").peer("硬盘的事我来").text());
  const traces = box.open(), mine = await traces.find({ saidBy: "owner", has: " 硬盘 " });
  assert.deepEqual([mine.total, spoken(mine.hits)[0], pasted(mine.hits)[1]], [3, "硬盘还剩多少", ["Disk 硬盘 full"]]);
  assert.deepEqual(mine.hits.map(hit => hit.words?.state === "read" && hit.words.further === true), [false, false, true], "in the opening words, after what is listed of them");
  assert.equal((await traces.find({ from: "2026-12-20", has: "硬盘" })).total, 4); assert.equal((await traces.find({ saidBy: "owner", has: "disk 硬盘 FULL" })).total, 1);
  assert.match(await notes(traces, { saidBy: "owner", has: "硬盘" }), /只比开口那句话/); assert.doesNotMatch(await notes(traces, { saidBy: "owner", words: true }), /只比/);
  const second = await traces.find({ saidBy: "owner", has: "硬盘", perPage: 2, page: 2 }); assert.deepEqual([second.total, second.pages, second.hits.length], [3, 2, 1]);
  for (const query of [{ has: "硬盘" }, { has: "硬盘", words: true }]) await assert.rejects(traces.find(query), refused(/要说清查什么/)); await assert.rejects(traces.find({ saidBy: "owner", has: "  " }), refused(/没写要挑哪个词/));
});

test("a word is looked for in what may be seen, so that asking cannot tell a covered value", async t => {
  const box = await place(t), key = `sk-proj-${random("base62", 40)}`, value = digits();
  await box.put(file(id(1)), new Session(id(1)).owner(`密码：Harbor2071，先看 ${key} 再说`).owner(paste(`登录密码\n${value}`)).owner([{ type: "text", text: "看图" }, { type: "image", source: {} }] as never).text());
  const traces = box.open(), of = async (has: string) => { const found = await traces.find({ saidBy: "owner", has }); return [found.total, found.notes.length]; };
  assert.deepEqual(await of("先看"), [1, 1]);
  for (const word of ["Harbor2071", "harbor", "2071", key, key.slice(0, 12), key.slice(20, 26), value, value.slice(0, 3), "不会有的字"]) assert.deepEqual(await of(word), [0, 1]);
  for (const mark of ["遮住了", "⟦", "一张图"]) assert.deepEqual(await of(mark), [0, 1], "marks of our own are not their words");
  assert.deepEqual(await of("，先看  再说"), [0, 1]);
});

test("a stretch that cannot be opened is counted, not taken as without the word, and the same whatever the word", async t => {
  const box = await place(t), filler = "垫".repeat(4000), body = (word: string) => new Session(id(1)).owner(filler).owner(word).owner(filler).owner("硬盘丙").text(), path = await box.put(file(id(1)), body("硬盘甲"));
  const change = async (word: string) => { const was = await stat(path); await writeFile(path, body(word)); await utimes(path, was.atime, was.mtime); }, of = async (has: string) => { const found = await traces.find({ saidBy: "owner", has }); return [found.total, /另有 (.*)，没法挑/.exec(found.notes.join("\n"))?.[1]]; };
  const traces = box.open(); assert.deepEqual(await of("硬盘"), [2, undefined]);
  await change("内存乙"); assert.deepEqual(await of("没这个词"), [0, "1 段的原文变过（再找一次就有）"]); assert.deepEqual(await of("内存"), [1, undefined], "the round after has read it again");
  await change("硬盘丁"); assert.deepEqual(await of("硬盘"), [1, "1 段的原文变过（再找一次就有）"]); assert.deepEqual(await of("硬盘"), [2, undefined]);
  await rm(path); assert.deepEqual(await of("硬盘"), [0, "4 段的原文件没了"]);
  const other = await box.put(file(id(2)), new Session(id(2), "2026-12-21", undefined, "c").owner(filler).owner("甲").owner(filler).text()); await of("甲"); const was = await stat(other); await writeFile(other, (await readFile(other, "utf8")).replace("甲", "乙")); await utimes(other, was.atime, was.mtime);
  assert.deepEqual(await of("乙"), [0, "4 段的原文件没了，1 段的原文变过（再找一次就有）"]);
});

test("everything found can be listed at once; without asking for it a page is fifty", async t => {
  const box = await place(t), session = new Session(id(1)); for (let i = 0; i < 520; i++) session.owner(`第${i}句`); await box.put(file(id(1)), session.text());
  const traces = box.open(), first = await traces.find({ saidBy: "owner" }), all = await traces.find({ saidBy: "owner", all: true });
  assert.deepEqual([first.total, first.pages, first.hits.length], [520, 11, 50]); assert.deepEqual([all.total, all.pages, all.page, all.hits.length], [520, 1, 1, 520]); assert.equal((await traces.find({ saidBy: "session", all: true })).pages, 1);
});

test("while records are still being taken in, what follows the last one taken in is minded all the same", async t => {
  const box = await place(t), value = digits(), said = paste(value); await box.put(file(id(1)), new Session(id(1)).owner(said).owner("上面那个是登录密码").text());
  for (const query of [{ words: true }, { has: value }, { has: value.slice(0, 3) }]) {
    await rm(box.state, { recursive: true, force: true }); const found = await box.open({ limits: { roundBytes: 100 } }).find({ saidBy: "owner", ...query }); assert.ok(found.coverage.waiting > 0, "one stretch taken in, the next not yet");
    assert.deepEqual([found.total, pasted(found.hits)], query.has ? [0, []] : [1, [[COVER]]]);
  }
});

test("words held twice are given from the one that opens", { skip: process.getuid?.() === 0 }, async t => {
  const box = await place(t), origin = new Session(id(1)).owner("硬盘满了怎么办").says("清"), first = await box.put(file(id(1)), origin.text()), second = await box.put(file(id(2)), origin.text());
  const traces = box.open(), of = async (query: Parameters<Traces["find"]>[0]) => (await traces.find({ saidBy: "owner", ...query })).hits.map(hit => [hit.session, hit.copies, spoken([hit])[0]]);
  assert.deepEqual(await of({ has: "硬盘" }), [[id(1), 1, "硬盘满了怎么办"]]);
  await chmod(first, 0o000); for (const query of [{ has: "硬盘" }, { words: true }]) assert.deepEqual(await of(query), [[id(2), 1, "硬盘满了怎么办"]]); await chmod(first, 0o600);
  await chmod(second, 0o000); assert.deepEqual((await traces.find({ saidBy: "owner", has: "没这个词" })).notes.length, 1, "one of them told it is not there"); await chmod(second, 0o600);
  await rm(first); for (const query of [{ has: "硬盘" }, { words: true }]) assert.deepEqual(await of(query), [[id(2), 1, "硬盘满了怎么办"]]);
  const after = await traces.find({ saidBy: "owner", has: "硬盘" }); assert.equal(after.notes.length, 1); assert.deepEqual((await traces.find({ saidBy: "owner" })).hits.map(hit => [hit.session, hit.gone]), [[id(2), false]]);
  await chmod(second, 0o000); assert.match((await traces.find({ saidBy: "owner", has: "硬盘" })).notes.join("\n"), /另有 1 段的原文件打不开，没法挑/); await chmod(second, 0o600);
});

test("one session kept in two folders is looked into where it opens, as when it is read", { skip: process.getuid?.() === 0 }, async t => {
  const box = await place(t), body = new Session(id(1)).owner("硬盘满了").text(), paths = [await box.put(`one/${id(1)}.jsonl`, body), await box.put(`two/${id(1)}.jsonl`, body)]; const traces = box.open(); assert.equal((await traces.find({ saidBy: "owner", has: "硬盘" })).total, 1);
  for (const path of paths) { await chmod(path, 0o000); const found = await traces.find({ saidBy: "owner", has: "硬盘" }); assert.deepEqual([found.total, found.notes.length], [1, 1], path.slice(-50)); await chmod(path, 0o600); }
  for (const path of paths) await chmod(path, 0o000); const none = await traces.find({ saidBy: "owner", has: "硬盘" }); assert.equal(none.total, 0); assert.match(none.notes.join("\n"), /另有 1 段的原文件打不开，没法挑/); for (const path of paths) await chmod(path, 0o600);
});

test("the length told of a paste is of what may be seen of it", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner(`密码：\n${paste("Harbor2071Harbor2071Harbor2071")}`).text());
  const words = (await box.open().find({ saidBy: "owner", words: true })).hits[0]!.words; assert.ok(words?.state === "read"); assert.deepEqual([words.pastes, words.pasted], [[COVER], COVER.length]);
});
