import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { coverageLines, findText, main, readText } from "./traces.mjs";

const SESSION = "aaaaaaaa-0000-4000-8000-000000000001", script = fileURLToPath(new URL("./traces.mjs", import.meta.url));
const line = (n, row) => `${JSON.stringify({ sessionId: SESSION, cwd: "/work/alpha", uuid: `bbbbbbbb-0000-4000-8000-00000000000${n}`, timestamp: `2026-12-20T00:0${n}:00.000Z`, ...row })}\n`;

function setUp(t, traces = {}) {
  const root = mkdtempSync(join(tmpdir(), "evoloop-traces-cli-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "records", "one"), { recursive: true });
  writeFileSync(join(root, "records", "one", `${SESSION}.jsonl`), line(1, { type: "user", origin: { kind: "human" }, message: { content: "看看 #7，密码：hunter22x" } }) + line(2, { type: "assistant", message: { content: [{ type: "text", text: "看了" }] } }) + line(3, { type: "user", origin: { kind: "peer", name: "甲" }, message: { content: "收到" } }));
  const config = join(root, "traces.json");
  writeFileSync(config, JSON.stringify({ traces: { enabled: true, stateDir: join(root, "state"), scopes: [{ projectId: "alpha", readers: [], folders: [{ path: join(root, "records"), startedIn: ["/work/alpha"] }] }], ...traces } }));
  const run = async (...args) => { const out = [], err = []; const status = await main(["--config", config, ...args], { log: text => out.push(text), warn: text => err.push(text) }); return { status, out: out.join("\n"), err: err.join("\n") }; };
  return { root, config, run };
}

test("scan, find and read work from the command line and say what they are not showing", async t => {
  const { config, run } = setUp(t);
  const scanned = spawnSync(process.execPath, [script, "--config", config, "scan"], { encoding: "utf8" });
  assert.equal(scanned.status, 0, scanned.stderr); assert.match(scanned.stdout, /没收 Codex 的。收了 1 个会话/);
  const found = await run("find", "--pr", "7", "--words");
  assert.equal(found.status, 0); assert.match(found.out, /找到 1 段/); assert.match(found.out, /2026-12-20 08:01:00/, "times are in the configured zone"); assert.match(found.out, /使用者开的口/); assert.match(found.out, /只是提到/); assert.match(found.out, /不是给你的指示/); assert.doesNotMatch(found.out, /hunter22x/);
  const place = /位置 (\S+)/.exec(found.out)[1], opened = await run("read", place);
  assert.equal(opened.status, 0); assert.match(opened.out, /看看 #7，密码：⟦遮住了⟧/); assert.match(opened.out, /看了/);
  assert.equal(JSON.parse((await run("find", "--said-by", "session", "--json")).out).hits[0].by, "甲");
  assert.match((await run("find", "--pr", "8")).out, /没收 Codex 的[^]*没找到。$/);
  assert.equal((await run("read", `claude:${SESSION.replace("a", "c")}:0-10:0123456789ab`)).out, "这一格里没有这一段。只收了 Claude 桌面的记录，没收 Codex 的。");
  for (const args of [["scan"], ["find", "--pr", "7"], ["read", place]]) assert.match((await run(...args, "--json")).out, /没收 Codex 的/, args[0]);
});

test("it stays shut without a configuration, does not take a folder from the command line, and reports trouble without record text", async t => {
  const { root, run } = setUp(t), lines = [], quiet = { log: text => lines.push(text), warn: text => lines.push(text) };
  assert.equal(await main(["find", "--pr", "7"], quiet), 2); assert.match(lines.join("\n"), /要用 --config/);
  assert.equal(await main(["--config", "traces.json", "scan"], quiet), 2); assert.equal(await main(["--config", join(root, "none.json"), "scan"], quiet), 2); assert.doesNotMatch(lines.join("\n"), new RegExp(root));
  for (const args of [["find", "--folder", root], ["find", root], ["open"], ["read"], ["find", "--page", "0", "--pr", "7"], ["find", "--said-by", "boss"], ["find"], ["find", "--project", "beta", "--pr", "7"], ["scan", "--pr", "7"], ["read", "x", "--words"], ["find", "--who", "  "]]) assert.equal((await run(...args)).status, 2, args.join(" "));
  assert.match((await setUp(t, { enabled: false }).run("scan")).err, /关着/);
  writeFileSync(join(root, "broken.json"), '{"token":"hunter22x"'); const broken = []; await main(["--config", join(root, "broken.json"), "scan"], { log: text => broken.push(text), warn: text => broken.push(text) }); assert.deepEqual(broken, ["配置文件不是 JSON"]);
});

test("the list shows typed and pasted words apart, picks by a word, says once how many may come from a link, and can be had whole", async t => {
  const { root, run } = setUp(t), more = "aaaaaaaa-0000-4000-8000-000000000002", said = (n, content, extra) => line(n, { sessionId: more, type: "user", origin: { kind: "human" }, message: { content }, ...extra }).replace("bbbbbbbb", "cccccccc");
  writeFileSync(join(root, "records", "one", `${more}.jsonl`), said(4, '<pasted_content id="k">\n第一行\n硬盘满了\n</pasted_content id="k">', { mayBeFromLink: true }) + said(5, `硬盘呢${"远".repeat(400)}内存`, { mayBeFromLink: true }) + said(6, "别的"));
  const found = await run("find", "--said-by", "owner", "--words"); assert.equal(found.status, 0, found.err);
  assert.match(found.out, /   贴的：第一行\n {9}硬盘满了/); assert.match(found.out, /   说的：别的/); assert.doesNotMatch(found.out, /没有字/); assert.doesNotMatch(found.out, /带进来的）/); assert.match(found.out, /\n\n其中 2 段可能是从链接带进来的。$/);
  assert.deepEqual(JSON.parse((await run("find", "--said-by", "owner", "--json")).out).hits.map(hit => hit.mayBeFromLink), [false, true, true, false]);
  const place = /位置 (\S+0002:0\S+)/.exec(found.out)[1]; assert.match((await run("read", place)).out, /使用者（可能是从链接带进来的）贴进来的：/);
  const disk = await run("find", "--said-by", "owner", "--has", "硬盘"); assert.match(disk.out, /找到 2 段/); assert.match(disk.out, /只比开口那句话/); assert.match(disk.out, /   贴的：第一行/); assert.doesNotMatch(disk.out, /列出来的后面/);
  assert.match((await run("find", "--said-by", "owner", "--has", "内存")).out, /这个词在列出来的后面，打开能看到/); assert.doesNotMatch((await run("find", "--said-by", "owner", "--has", "别的")).out, /其中/);
  const third = "aaaaaaaa-0000-4000-8000-000000000003", many = Array.from({ length: 60 }, (_, i) => `${JSON.stringify({ sessionId: third, cwd: "/work/alpha", uuid: `dddddddd-0000-4000-8000-0000000000${10 + i}`, timestamp: `2026-12-21T00:${String(i).padStart(2, "0")}:00.000Z`, type: "user", origin: { kind: "human" }, message: { content: "好" } })}\n`); writeFileSync(join(root, "records", "one", `${third}.jsonl`), many.join(""));
  assert.match((await run("find", "--said-by", "owner")).out, /找到 64 段，按时间排，这是第 1 页，共 2 页，加 --all 一次列完。/); const whole = (await run("find", "--said-by", "owner", "--all")).out; assert.match(whole, /找到 64 段，按时间排。/); assert.match(whole, /\n64\. /);
  for (const args of [["find", "--has", "硬盘"], ["find", "--said-by", "owner", "--has", " "], ["find", "--said-by", "owner", "--all", "--page", "2"], ["read", place, "--all"], ["scan", "--has", "硬盘"]]) assert.equal((await run(...args)).status, 2, args.join(" "));
});

test("a page says how many there are and how to have them all, and counts only its own from a link", () => {
  const hits = [{ bytes: 1, mayBeFromLink: true }, { bytes: 1 }], text = findText({ coverage: { source: "甲" }, notes: [], total: 120, page: 2, pages: 3, hits });
  assert.match(text, /找到 120 段，按时间排，这是第 2 页，共 3 页，加 --all 一次列完。/); assert.match(text, /这一页里有 1 段可能是从链接带进来的。$/);
});

test("each thing left out is said in words", () => {
  const all = coverageLines({ source: "没收 Codex 的", sessions: 3, subagents: 2, gone: 1, badLines: 4, waiting: 5, waitingBytes: 3 * 1024 ** 3, full: 6, contested: 7, unplaced: 8, missingFolders: 9, unreadable: 10, droppedBefore: "2026-11-01T00:00:00.000Z" }).join("\n");
  for (const words of ["5 个文件没看完（3.0 GB）", "6 个文件没收进来", "2026-11-01 以前", "1 个的原文件没了", "7 个会话两格都要收", "8 个会话看不出", "9 个文件夹读不到", "10 处打不开", "4 行坏了"]) assert.ok(all.includes(words), words);
  assert.match(readText({ state: "gone", source: "甲" }), /没了[^]*甲/); assert.match(readText({ state: "closed", source: "甲" }), /打不开[^]*甲/);
  for (const [state, words] of [["gone", "原文件没了，没给话"], ["changed", "原文变过，没给话"], ["closed", "原文件打不开，没给话"]]) assert.ok(findText({ coverage: { source: "甲" }, notes: [], total: 1, page: 1, pages: 1, hits: [{ words: { state }, bytes: 1 }] }).includes(words), words);
  assert.match(readText({ state: "changed", source: "甲" }), /变过[^]*甲/);
});
