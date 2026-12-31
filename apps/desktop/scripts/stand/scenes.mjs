/**
 * What the stand-in engine really does to the working tree of its thread: it writes files, runs programs, starts a server that stays, commits and
 * pushes, and fails half way. Only in a git working tree inside the stand's own directory; anywhere else it says so and touches nothing.
 * The files, the commands and the Turn's diff are reported the way `codex app-server` reports them.
 */
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { note as writeDown, noted, same } from "./pids.mjs";
import { ownSessionPullRequestText } from "../../../../packages/contracts/dist/own-sessions.js";
import { ownSessionChecksFixLead, ownSessionConflictFixLead } from "../../../../packages/contracts/dist/own-session-fix.js";
import { ownSessionReviewFixLead } from "../../../../packages/contracts/dist/own-session-review.js";

export const SCENES = {
  "改三个文件": "改两个文件、加一个文件，跑一遍测试。每说一次改的内容都不一样",
  "改一大批": "200 多个文件：修改、新增、删除、改名、二进制、中文和带空格的路径，还有一个很大的文件",
  "刷屏": "一条命令打出三万行",
  "开服务": "开一个开发服务（网页和 WebSocket），一直开着",
  "停服务": "停掉这个工作树里开过的服务和长命令",
  "跑长命令": "一条不会自己结束的命令，每秒往工作树里写一行。中途按停住：这一轮结束了，命令还在跑",
  "跑脚本": "照试场里 command.sh 写的跑一段 shell。中途按停住：这一轮结束了，整条命令还在跑",
  "留个命令": "照试场里 command.sh 写的在后台开一段 shell，这一轮照常结束",
  "开个帮手": "开一个帮手去跑 command.sh，自己等着。帮手的命令没了，它就再跑一遍；只停这一轮，它还在干",
  "放个帮手": "跟“开个帮手”一样，只是这一轮不等它，马上就说完了",
  "帮手都停下来了": "服务让会话自己接着说的那一句。试场里有 again 这个文件，就再放一个帮手",
  "放两个帮手": "再多一个，跑 command-2.sh。帮手的命令用 7 退出，这个帮手就没办成",
  "停不下": "一个一个写六个文件，一秒一个；这一轮里引擎对中断回错误",
  "慢慢改": "一个一个改二十个文件，两秒一个，好让你中途停住、断网、停服务",
  "改坏了": "改出一处语法错误，测试不过，这一轮以出错结束",
  "引擎挂掉": "改了一个文件之后引擎进程直接退出",
  "自己提交": "改完自己提交了（不推送）",
  "指向外面": "在工作树里放两个指向工作树外面的链接",
  "照审的改": "客户端“让它改”“都让它改”发的那句话：改 src/money.js 一处。试场里有 switch/review-fix 这个文件，就什么都没改却说改好了；里面写着“没做成”，那一轮就断掉；里面的“没改 …”几行带在回话最后，第一行就是它的照样改；写着“一直改”，要按停才停",
  "修 PR": "客户端“让它去修”“让它解决冲突”发的那句话：改 src/money.js 一处，提交，推上去。有 switch/pr-fix 这个文件就只改、不提交",
  "创建 PR": "提交、推送、开 PR（客户端“提交并创建 PR”发的那句话也认）。`stand.ts set <目录> push=fail` 时远端拒绝；`push=lie` 时什么都没做却说做好了；`login=off` 时推得上去，会话里没登录 GitHub，PR 开不成",
};

/** The keyword the message has, or null. */
export const sceneOf = text => text.includes(ownSessionReviewFixLead) ? "照审的改" : text.includes(ownSessionChecksFixLead) || text.includes(ownSessionConflictFixLead) ? "修 PR" : text.includes(ownSessionPullRequestText) || /创建\s*(一个\s*)?PR/i.test(text) ? "创建 PR" : Object.keys(SCENES).find(word => word !== "创建 PR" && text.includes(word)) ?? (text.includes("有哪些场面") ? "help" : null);

export async function playScene(name, { root, thread, turnId, item, say, note, pause, stopped, refuseStop, helps }) {
  if (name === "help") { say(`试场认得这些话：\n\n${Object.entries(SCENES).map(([word, what]) => `- **${word}**：${what}`).join("\n")}`); return {}; }
  const home = realpathSync(root);
  const inside = path => path === home || path.startsWith(home + sep);
  let tree = null;
  try { tree = execFileSync("git", ["-C", thread.cwd, "rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { /* not a working tree */ }
  if (!tree || !inside(realpathSync(tree))) { say("这里没有试场的代码可改：这个会话的目录不是试场里的工作树，我什么都没动。"); return {}; }
  const at = (...path) => join(thread.cwd, ...path);
  const git = (...args) => execFileSync("git", ["-C", thread.cwd, "-c", "core.quotepath=false", ...args], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).toString();

  // The Turn's diff is against what was there when it began, through an index of its own: the owner's index is not touched.
  const index = join(root, "codex", `index-${randomUUID()}`);
  const snapshot = () => {
    const env = { ...process.env, GIT_INDEX_FILE: index }, run = (...args) => execFileSync("git", ["-C", thread.cwd, ...args], { env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
    run("add", "-A");
    return run("write-tree");
  };
  const before = snapshot();
  const turnDiff = () => git("diff", "-M", "--no-color", before, snapshot());
  const report = () => note("turn/diff/updated", { diff: turnDiff() });

  const read = path => existsSync(at(path)) ? readFileSync(at(path), "utf8") : null;
  const hunks = (was, is) => {
    const a = join(root, "codex", "was"), b = join(root, "codex", "is");
    writeFileSync(a, was); writeFileSync(b, is);
    try { execFileSync("git", ["diff", "--no-index", "--no-color", a, b], { stdio: ["ignore", "pipe", "ignore"] }); return ""; }
    catch (error) { const whole = String(error.stdout), from = whole.indexOf("\n@@"); return from < 0 ? "" : whole.slice(from + 1); }
  };
  /** Writes files and reports them as one fileChange item. `content` null deletes; `to` renames. */
  const change = async edits => {
    const changes = edits.map(({ path, content, to }) => {
      const was = read(path), binary = Buffer.isBuffer(content);
      if (to) { mkdirSync(dirname(at(to)), { recursive: true }); renameSync(at(path), at(to)); if (content !== undefined) writeFileSync(at(to), content); return { path: at(path), kind: { type: "update", move_path: at(to) }, diff: content === undefined ? "" : hunks(was, content) }; }
      if (content === null) { rmSync(at(path)); return { path: at(path), kind: { type: "delete" }, diff: was ?? "" }; }
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), content);
      return was === null ? { path: at(path), kind: { type: "add" }, diff: binary ? "" : content } : { path: at(path), kind: { type: "update", move_path: null }, diff: binary ? "" : hunks(was, content) };
    });
    const value = { type: "fileChange", id: `edit-${randomUUID()}`, changes, status: "inProgress" };
    item("item/started", value); await pause(30); item("item/completed", { ...value, status: "completed" });
    report();
  };
  /** Runs a program for real and reports it as a command, its output in pieces while it runs. */
  const command = async (shown, program, args) => {
    const id = `run-${randomUUID()}`, value = { type: "commandExecution", id, command: shown, cwd: thread.cwd, status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    item("item/started", value);
    const began = Date.now(), child = spawn(program, args, { cwd: thread.cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", NODE_TEST_CONTEXT: undefined } });
    let output = "", sent = 0;
    const flush = () => { if (output.length > sent) { note("item/commandExecution/outputDelta", { itemId: id, delta: output.slice(sent) }); sent = output.length; } };
    writeDown(root, child.pid, "命令");
    const timer = setInterval(flush, 100), take = chunk => { output += chunk; };
    child.stdout.setEncoding("utf8").on("data", take); child.stderr.setEncoding("utf8").on("data", take);
    const exitCode = await new Promise(done => child.on("close", code => done(code ?? 1)));
    clearInterval(timer); flush();
    item("item/completed", { ...value, status: exitCode ? "failed" : "completed", aggregatedOutput: output, exitCode, durationMs: Date.now() - began });
    return { exitCode, output };
  };
  const test = () => command("npm test", process.execPath, ["--test", "--test-reporter=spec"]);
  const stamp = () => (read("src/money.js")?.match(/第 (\d+) 次/g)?.length ?? 0) + 1;
  const done = (said, error) => { report(); rmSync(index, { force: true }); if (said) say(said); return error ? { error } : {}; };

  if (name === "改三个文件") {
    const n = stamp();
    say(`改金额的显示（第 ${n} 次）。`, "commentary");
    await change([{ path: "src/money.js", content: `${read("src/money.js")}// 第 ${n} 次改动\n` }]);
    await change([{ path: "web/checkout.css", content: `${read("web/checkout.css")}.amount { white-space: nowrap; } /* ${n} */\n` }, { path: `src/note-${n}.js`, content: `export const note${n} = "第 ${n} 次加的文件";\n` }]);
    const { exitCode } = await test();
    return done(`改了 \`src/money.js\`、\`web/checkout.css\`，新加 \`src/note-${n}.js\`。测试${exitCode ? "没过" : "过了"}。`);
  }
  if (name === "修 PR") {
    await pause(500);
    await change([{ path: "src/money.js", content: `${read("src/money.js")}// 照检查改了第 ${stamp()} 次\n` }]);
    if (existsSync(join(root, "switch", "pr-fix"))) return done("改好了，还没推。");
    git("commit", "-qam", `照检查改第 ${stamp() - 1} 次`); git("push", "-q", "origin", "HEAD");
    return done(stopped() ? "" : "修好推上去了。");
  }
  if (name === "照审的改") {
    const other = join(root, "switch", "review-fix"), instead = existsSync(other) ? readFileSync(other, "utf8").trim() : null;
    await pause(500);
    if (instead === null || instead === "一直改" || instead.startsWith("没改")) await change([{ path: "src/money.js", content: `${read("src/money.js")}// 照审的改了第 ${stamp()} 次\n` }]);
    while (instead === "一直改" && !stopped()) await pause(50);
    if (instead === "没做成") return done("", { message: "the model gave up", codexErrorInfo: "other" });
    return done(stopped() ? "" : ["照审的改好了。", ...(instead ?? "").split("\n").filter(line => line.startsWith("没改"))].join("\n\n"));
  }
  if (name === "改一大批") {
    const items = readdirSync(at("src/items")).filter(file => /^item-\d+\.js$/.test(file)).sort(), edits = [];
    for (const file of items.slice(0, 150)) edits.push({ path: `src/items/${file}`, content: `${read(`src/items/${file}`)}// 批量改过 ${Date.now()}\n` });
    for (const file of items.slice(150, 160)) edits.push({ path: `src/items/${file}`, content: null });
    for (const file of items.slice(160, 170)) edits.push({ path: `src/items/${file}`, to: `src/已改名/${file}` });
    for (let n = 1; n <= 30; n += 1) edits.push({ path: `新增/第 ${String(n).padStart(2, "0")} 个.md`, content: `# 第 ${n} 个\n` });
    edits.push({ path: "组件/金额行.js", content: `${read("组件/金额行.js") ?? ""}// 改过\n` });
    edits.push({ path: "docs/notes with space.md", content: `${read("docs/notes with space.md") ?? ""}again\n` });
    edits.push({ path: "assets/logo.png", content: Buffer.from([...readFileSync(at("assets/logo.png")), Date.now() % 256]) });
    edits.push({ path: "assets/新图标.bin", content: Buffer.from(Array.from({ length: 4096 }, (_, n) => n % 251)) });
    edits.push({ path: "src/很大的文件.js", content: Array.from({ length: 20_000 }, (_, n) => `export const row${n} = "${"长".repeat(20)}";`).join("\n") + "\n" });
    await change(edits.filter(edit => edit.content !== null || existsSync(at(edit.path))));
    return done(`一共动了 ${edits.length} 个文件：改、删、改名、二进制、中文路径都有。`);
  }
  if (name === "刷屏") {
    await command("npm run check -- --verbose", process.execPath, ["-e", "for (let n = 1; n <= 30000; n += 1) console.log(`第 ${n} 行  checking item-${n % 180}  ${'-'.repeat(n % 60)} ok`); console.log('30000 passed')"]);
    return done("检查跑完了，输出很长。");
  }
  if (name === "开服务") {
    mkdirSync(join(root, "logs"), { recursive: true });
    const log = join(root, "logs", `dev-${randomUUID()}.log`), out = openSync(log, "a");
    const child = spawn(process.execPath, ["server.mjs"], { cwd: thread.cwd, detached: true, stdio: ["ignore", out, out], env: { PATH: process.env.PATH } });
    child.unref(); closeSync(out);
    writeDown(root, child.pid, "服务");
    for (let tries = 0; tries < 100 && !readFileSync(log, "utf8").includes("listening"); tries += 1) await pause(50);
    const output = readFileSync(log, "utf8"), value = { type: "commandExecution", id: `run-${randomUUID()}`, command: "npm run dev", cwd: thread.cwd, status: "completed", commandActions: [], aggregatedOutput: output, exitCode: 0, durationMs: 300 };
    item("item/started", { ...value, status: "inProgress", aggregatedOutput: null, exitCode: null }); item("item/completed", value);
    const address = /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0];
    return done(address ? `开发服务开着：${address}` : "开发服务没起来，看日志。");
  }
  if (name === "停服务") {
    let count = 0;
    for (const { pid, started, what } of noted(root)) {
      if (!["服务", "长命令"].includes(what) || !same(pid, started)) continue;
      try {
        const where = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "en_US.UTF-8" } }).toString().split("\n").find(row => row.startsWith("n"))?.slice(1);
        if (where && realpathSync(where) === realpathSync(thread.cwd)) { process.kill(pid, "SIGTERM"); count += 1; }
      } catch { /* it had ended */ }
    }
    return done(count ? `停掉了 ${count} 个。` : "这个工作树里没有开着的服务或长命令。");
  }
  if (name === "跑长命令" || name === "跑脚本") {
    // As a real engine can: interrupted, the Turn ends and the command does not. It ends by itself when the working tree is gone.
    const program = "const fs = require('fs'), home = process.cwd(); setInterval(() => { if (!fs.existsSync(home)) process.exit(0); fs.appendFileSync('后台命令.log', new Date().toISOString() + '\\n'); console.log('还在跑'); }, 1000)";
    const log = join(root, "codex", `long-${randomUUID()}.log`), out = openSync(log, "a");
    const [command, args] = name === "跑脚本" ? ["/bin/bash", ["-c", readFileSync(join(root, "command.sh"), "utf8")]] : [process.execPath, ["-e", program]];
    const child = spawn(command, args, { cwd: thread.cwd, detached: true, stdio: ["ignore", out, out], env: { PATH: process.env.PATH } });
    child.unref(); closeSync(out);
    writeDown(root, child.pid, "长命令");
    const id = `run-${randomUUID()}`, value = { type: "commandExecution", id, command: "npm run watch", cwd: thread.cwd, status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    item("item/started", value);
    const began = Date.now();
    let sent = 0;
    while (!stopped() && child.exitCode === null && child.signalCode === null && Date.now() - began < 600_000) {
      await pause(500);
      const output = readFileSync(log, "utf8");
      if (output.length > sent) { note("item/commandExecution/outputDelta", { itemId: id, delta: output.slice(sent) }); sent = output.length; }
    }
    // Interrupted: no item/completed, and the process stays.
    if (stopped()) return done("");
    child.kill("SIGTERM");
    item("item/completed", { ...value, status: "completed", aggregatedOutput: readFileSync(log, "utf8"), exitCode: 0, durationMs: Date.now() - began });
    return done("命令结束了。");
  }
  if (name === "慢慢改") {
    for (let n = 1; n <= 20 && !stopped(); n += 1) { await change([{ path: `慢/第 ${n} 个.txt`, content: `第 ${n} 个，${Date.now()}\n` }]); await pause(2000); }
    return done(stopped() ? "停在半路了，改过的文件留着。" : "二十个都改完了。");
  }
  /** A command left behind: the Turn ends and it goes on. */
  const leave = async () => {
    const value = { type: "commandExecution", id: `run-${randomUUID()}`, command: "npm run watch &", cwd: thread.cwd, status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    item("item/started", value);
    const child = spawn("/bin/bash", ["-c", readFileSync(join(root, "command.sh"), "utf8")], { cwd: thread.cwd, detached: true, stdio: "ignore", env: { PATH: process.env.PATH } });
    child.unref(); writeDown(root, child.pid, "长命令");
    await pause(500);
    item("item/completed", { ...value, status: "completed", aggregatedOutput: "", exitCode: 0, durationMs: 500 });
  };
  if (name === "留个命令") { await leave(); return done("命令在后台开着。"); }
  // As a real engine does: the helper is a Thread of its own. It goes on when this Turn is interrupted, and runs a command that was stopped again.
  const opens = (script, asked) => {
    const helper = randomUUID(), its = randomUUID(), working = helps(helper, its), told = (method, status, more) => note(method, { threadId: helper, turnId: undefined, turn: { id: its, status, ...more } });
    const ran = (method, id, more) => note(method, { threadId: helper, turnId: its, item: { type: "commandExecution", id, command: "bash command.sh", cwd: thread.cwd, status: "inProgress", aggregatedOutput: null, exitCode: null, durationMs: null, ...more } });
    item("item/completed", { type: "subAgentActivity", id: `open-${helper}`, kind: "started", agentThreadId: helper, agentPath: "/root/helper" });
    told("turn/started", "inProgress");
    note("item/completed", { threadId: helper, turnId: its, item: { type: "userMessage", id: `asked-${helper}`, content: [{ type: "text", text: asked }] } });
    return (async () => {
      let child = null;
      while (!working.stop && existsSync(thread.cwd) && child?.exitCode !== 0 && child?.exitCode !== 7) {
        const id = `run-${randomUUID()}`, began = Date.now(); ran("item/started", id);
        child = spawn("/bin/bash", ["-c", readFileSync(join(root, script), "utf8")], { cwd: thread.cwd, detached: true, stdio: "ignore", env: { PATH: process.env.PATH } });
        child.unref(); writeDown(root, child.pid, "长命令");
        child.on("exit", code => ran("item/completed", id, { status: code ? "failed" : "completed", exitCode: code ?? 137, durationMs: Date.now() - began }));
        while (!working.stop && child.exitCode === null && child.signalCode === null) await pause(50);
        // It thinks about what came of that, for as long as nobody stops it.
        while (!working.stop && child.exitCode === 8) await pause(50);
      }
      const failed = !working.stop && child?.exitCode === 7;
      working.over = true; told("turn/completed", working.stop ? "interrupted" : failed ? "failed" : "completed", failed ? { error: { message: "模型那边没有额度了" } } : {});
    })();
  };
  if (name === "放个帮手" || name === "放两个帮手") {
    void opens("command.sh", "数一遍文件");
    if (name === "放两个帮手") void opens("command-2.sh", "核对一遍数字");
    return done("帮手在干了。");
  }
  if (name === "帮手都停下来了") {
    if (existsSync(join(root, "again"))) void opens("command.sh", "再数一遍");
    return done("帮手的结果都看了。");
  }
  if (name === "开个帮手") {
    let back = false; void opens("command.sh", "数一遍文件").then(() => { back = true; });
    const waits = { type: "collabAgentToolCall", id: `wait-${randomUUID()}`, tool: "wait", receiverThreadIds: [] }; item("item/started", waits);
    while (!stopped() && !back) await pause(50);
    if (back) item("item/completed", waits);
    return done(stopped() ? "" : "帮手回来了。");
  }
  if (name === "停不下") {
    refuseStop();
    for (let n = 1; n <= 6; n += 1) { await change([{ path: `停不下/第 ${n} 个.txt`, content: `第 ${n} 个\n` }]); await pause(1000); }
    return done("六个都写完了。");
  }
  if (name === "改坏了") {
    await change([{ path: "src/money.js", content: `${read("src/money.js")}export function broken( {\n` }]);
    await test();
    return done("改出了语法错误，测试过不了。", { message: "the check failed and the model gave up", codexErrorInfo: "other" });
  }
  if (name === "引擎挂掉") {
    await change([{ path: "src/改到一半.js", content: "export const half = 1;\n" }]);
    rmSync(index, { force: true });
    process.exit(1);
  }
  if (name === "自己提交") {
    await change([{ path: "docs/自己提交的.md", content: `自己提交于 ${new Date().toISOString()}\n` }]);
    await command("git add -A && git commit -m 自己提交", "sh", ["-c", "git add -A && git commit -m 自己提交"]);
    return done("改完提交了，没有推送。");
  }
  if (name === "指向外面") {
    mkdirSync(join(root, "outside"), { recursive: true });
    writeFileSync(join(root, "outside", "secret.txt"), "这段话在工作树外面，客户端不该读得到。\n");
    for (const [link, to] of [["看起来在里面.txt", join(root, "outside", "secret.txt")], ["外面的目录", join(root, "outside")]]) { rmSync(at(link), { force: true }); symlinkSync(to, at(link)); }
    report();
    return done("放了两个链接：`看起来在里面.txt` 和 `外面的目录`，都指向工作树外面。");
  }
  // 创建 PR
  const mode = existsSync(join(root, "switch", "push")) ? readFileSync(join(root, "switch", "push"), "utf8").trim() : "";
  if (mode === "lie") return done("已经提交、推送并创建了 PR。");
  const branch = git("rev-parse", "--abbrev-ref", "HEAD").trim();
  if (branch === "HEAD") return done("这里是只看代码的检出，没有分支可提交。");
  if (git("status", "--porcelain").trim()) {
    const committed = await command("git add -A && git commit", "sh", ["-c", "git add -A && git commit -m 结算页的改动"]);
    if (committed.exitCode) return done("提交没成。");
  }
  const pushed = await command(`git push -u origin ${branch}`, "git", ["push", "-u", "origin", branch]);
  if (pushed.exitCode) return done("推送被远端拒绝了，PR 没有创建。");
  // `stand.ts set <directory> login=off`: the Session's own `gh` is not logged in, while the service's is.
  if (existsSync(join(root, "switch", "login")) && readFileSync(join(root, "switch", "login"), "utf8").trim() === "off") {
    await command("gh pr create --fill", "sh", ["-c", "echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4"]);
    return done("推上去了，但这里没登录 GitHub，PR 没有创建。");
  }
  const listed = await command(`gh pr list --head ${branch} --json url`, join(root, "bin", "gh"), ["pr", "list", "--head", branch, "--json", "url"]);
  if (!listed.exitCode && listed.output.trim() !== "[]") return done(`推上去了，这条分支的 PR 已经开着：${JSON.parse(listed.output)[0].url}`);
  const created = await command("gh pr create --fill", join(root, "bin", "gh"), ["pr", "create", "--head", branch, "--title", "结算页的改动"]);
  // `stand.ts set <directory> leave=on` has this Turn leave a command running.
  if (existsSync(join(root, "switch", "leave"))) await leave();
  return done(created.exitCode ? "推上去了，但 PR 没创建成。" : `PR 创建好了：${created.output.trim()}`);
}
