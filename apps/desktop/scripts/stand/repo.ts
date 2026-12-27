/**
 * The stand's repository for trying one's own coding Sessions: a bare repository on this machine as `origin`, a clone of it, a few branches in the
 * states a client has to tell apart, and working trees for two seats. Nothing talks to GitHub. Everything is inside the stand's directory.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

export interface Repository {
  remote: string; path: string; defaultBranch: string;
  worktrees: { seat: string; look: string; elsewhere: string };
  branches: { seat: string; free: string; checkedOut: string; remoteOnly: string };
  online: string;
}

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

/** A small PNG of one colour: a binary file that changes when the colour does. */
export function png(red: number, green: number, blue: number, size = 24): Buffer {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) raw.set([red, green, (blue + x + y) % 256], y * (size * 3 + 1) + 1 + x * 3);
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buffer: Buffer) => { let c = 0xffffffff; for (const byte of buffer) c = table[(c ^ byte) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const files: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "checkout-demo", private: true, type: "module", scripts: { test: "node --test", lint: "node scripts/lint.mjs", dev: "node server.mjs" } }, null, 2)}\n`,
  ".gitignore": "node_modules/\ndist/\n.env\n",
  "src/money.js": "/** Amounts are kept in cents. */\nexport function formatAmount(cents) {\n  return `¥ ${(cents / 100).toFixed(2)}`;\n}\n",
  "tests/money.test.js": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { formatAmount } from "../src/money.js";\n\ntest("two places", () => assert.equal(formatAmount(1234), "¥ 12.34"));\ntest("zero", () => assert.equal(formatAmount(0), "¥ 0.00"));\n',
  "scripts/lint.mjs": 'console.log("lint ok");\n',
  "web/checkout.html": '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>结算页</title>\n<link rel="stylesheet" href="/checkout.css">\n</head>\n<body>\n<main class="checkout">\n  <h1>确认订单</h1>\n  <dl class="summary">\n    <dt>商品金额</dt><dd class="amount">¥ 1,234,567.00</dd>\n    <dt>运费</dt><dd class="amount">¥ 12.00</dd>\n  </dl>\n  <button class="pay" type="button">提交订单</button>\n  <p class="live">实时连接：<span id="tick">等待</span></p>\n</main>\n<script>\n  const socket = new WebSocket(`ws://${location.host}/live`);\n  socket.onmessage = event => { document.querySelector("#tick").textContent = event.data; };\n  socket.onclose = () => { document.querySelector("#tick").textContent = "断开了"; };\n  document.querySelector(".pay").onclick = () => console.log("提交订单");\n</script>\n</body>\n</html>\n',
  "web/checkout.css": "body { margin: 0; font-family: system-ui; background: #f6f7f9; }\n.checkout { max-width: 640px; margin: 0 auto; padding: 24px; }\n.summary { display: grid; grid-template-columns: 1fr 90px; gap: 8px; }\n.amount { margin: 0; text-align: right; }\n.pay { width: 100%; height: 48px; margin-top: 24px; }\n",
  "docs/说明.md": "# 结算页\n\n金额用分存，显示两位小数。\n",
  "docs/notes with space.md": "A file whose name has spaces.\n",
  "组件/金额行.js": "export const 金额行 = (名称, 分) => `${名称}：${(分 / 100).toFixed(2)}`;\n",
};

/** `more` are files the first commit holds besides, so that every branch and working tree has them. */
export function makeRepository(root: string, more: Record<string, string> = {}): Repository {
  const remote = join(root, "remote.git"), path = join(root, "repo"), trees = join(root, "worktrees");
  const at = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const write = (base: string, name: string, content: string | Buffer) => { mkdirSync(dirname(join(base, name)), { recursive: true }); writeFileSync(join(base, name), content); };
  const identify = (cwd: string) => { at(cwd, "config", "user.name", "试场"); at(cwd, "config", "user.email", "stand@example.invalid"); at(cwd, "config", "commit.gpgsign", "false"); };
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, path], { stdio: "ignore" });
  identify(path);
  for (const [name, content] of Object.entries({ ...files, ...more })) write(path, name, content);
  write(path, "server.mjs", execFileSync("cat", [here("server.mjs")]));
  write(path, "assets/logo.png", png(40, 90, 200));
  for (let n = 1; n <= 180; n += 1) write(path, `src/items/item-${String(n).padStart(3, "0")}.js`, `export const item${n} = {\n  id: ${n},\n  price: ${n * 100},\n  label: "item ${n}",\n};\n`);
  at(path, "add", "-A"); at(path, "commit", "-qm", "结算页的起点"); at(path, "push", "-q", "-u", "origin", "HEAD:main"); at(path, "remote", "set-head", "origin", "main");

  const branches = { seat: "fix/login-mobile", free: "fix/home-load", checkedOut: "fix/checked-out", remoteOnly: "fix/remote-only" };
  for (const [branch, name] of [[branches.free, "首页加载"], [branches.checkedOut, "别处在用"], [branches.remoteOnly, "只在远端"]] as const) {
    at(path, "switch", "-qc", branch, "main"); write(path, `docs/${name}.md`, `${name}\n`); at(path, "add", "-A"); at(path, "commit", "-qm", name); at(path, "push", "-q", "-u", "origin", branch); at(path, "switch", "-q", "main");
  }
  at(path, "branch", "-qD", branches.remoteOnly);
  const worktrees = { seat: join(trees, "开发"), look: join(trees, "只看"), elsewhere: join(trees, "别处") };
  mkdirSync(trees, { recursive: true });
  at(path, "worktree", "add", "-q", "-b", branches.seat, worktrees.seat, "main");
  at(path, "worktree", "add", "-q", "--detach", worktrees.look, "main");
  at(path, "worktree", "add", "-q", worktrees.elsewhere, branches.checkedOut);
  // Somebody else pushes to main after the clone, so a new branch made from the local `main` is visibly behind.
  const other = join(root, "somebody");
  execFileSync("git", ["clone", "-q", remote, other], { stdio: "ignore" });
  identify(other);
  write(other, "docs/别人刚推的.md", "新分支应该看得到这个文件。\n"); at(other, "add", "-A"); at(other, "commit", "-qm", "别人刚推到主分支的一笔"); at(other, "push", "-q", "origin", "main");
  // What is "online": a copy of the remote's `main` that only `bin/deploy` moves, apart from every working tree.
  const online = join(root, "online");
  execFileSync("git", ["clone", "-q", remote, online], { stdio: "ignore" });
  return { remote, path, defaultBranch: "main", worktrees, branches, online };
}

/** Another working tree that only looks: a detached checkout of `main`. */
export function makeLookTree(root: string, path: string, name: string): string {
  const tree = join(root, "worktrees", name);
  execFileSync("git", ["-C", path, "worktree", "add", "-q", "--detach", tree, "main"], { stdio: "ignore" });
  return tree;
}

/** The stand's programs (`gh`, `prepare`, `deploy`) and the switches a tester turns (`stand.ts set`): the push refused, a slow `prepare`, and so on. */
export function makePrograms(root: string): void {
  const bin = join(root, "bin"), program = (name: string, body: string) => { writeFileSync(join(bin, name), body, { mode: 0o755 }); chmodSync(join(bin, name), 0o755); };
  mkdirSync(bin, { recursive: true }); mkdirSync(join(root, "switch"), { recursive: true }); mkdirSync(join(root, "gh"), { recursive: true });
  program("gh", `#!/bin/sh\nexport EVOLOOP_STAND_ROOT='${root}'\nexec '${process.execPath}' '${here("gh.mjs")}' "$@"\n`);
  // What an owner would list as `prepare` for the repository: it puts a dependency in, or takes its time, or fails.
  program("prepare", `#!/bin/sh\ncase "$(cat '${root}/switch/prepare' 2>/dev/null)" in\n  slow) sleep 30 ;;\n  fail) echo "prepare: 装依赖失败" >&2; exit 1 ;;\nesac\nmkdir -p node_modules/demo && echo '{"name":"demo"}' > node_modules/demo/package.json\n`);
  program("deploy", `#!/bin/sh\nset -e\ncd '${root}/online'\ngit fetch -q origin\ngit reset -q --hard origin/main\necho "已上线 main 的 $(git rev-parse --short HEAD)，线上目录 ${root}/online"\n`);
  // A push is refused for real while the switch says so.
  writeFileSync(join(root, "remote.git", "hooks", "pre-receive"), `#!/bin/sh\n[ "$(cat '${root}/switch/push' 2>/dev/null)" = fail ] && { echo "试场：远端拒绝了这次推送" >&2; exit 1; }\nexit 0\n`, { mode: 0o755 });
}
