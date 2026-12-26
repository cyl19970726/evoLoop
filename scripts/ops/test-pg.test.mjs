import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { MARKER, currentBranch, databaseName, instanceName, instancePath, list, serverOn, start, stop } from "./test-pg.mjs";
import { repoRoot } from "./disk-reclaim.mjs";

test("instance names map to the worktree and to a database name the integration guard accepts", () => {
  assert.equal(instanceName("wt-Effort"), "wt-effort");
  assert.equal(databaseName("wt-effort"), "evoloop_wt_effort_test");
  assert.match(databaseName("q1b"), /^evoloop(?:_[a-z0-9]+)*_test$/);
  for (const bad of ["", "../x", "a b", "-x", "a/b", "x".repeat(60)]) assert.throws(() => instanceName(bad), /instance name/);
});

test("the instance directory is a direct child of an absolute root outside the repository", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tp-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(instancePath(root, "wt-a"), join(root, "wt-a"));
  assert.throws(() => instancePath("relative", "a"), /absolute/);
  assert.throws(() => instancePath(undefined, "a"), /absolute/);
  assert.throws(() => instancePath(join(repoRoot, "pg"), "a"), /outside the repository/);
  assert.throws(() => instancePath(root, "../escape"), /instance name/);
});

test("start writes the owner marker and returns the URL; stop and list work on the same directory", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tp-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const exec = (file, args) => { calls.push(`${file.split("/").pop()} ${args.slice(0, 2).join(" ")}`); return ""; };
  const result = await start({ root, name: "wt-a", worktree: "/work/wt-a", binDir: "/pg/bin", exec });
  assert.match(result.url, /^postgres:\/\/evoloop@127\.0\.0\.1:\d+\/evoloop_wt_a_test$/);
  const marker = JSON.parse(readFileSync(join(result.dir, MARKER), "utf8"));
  assert.deepEqual([marker.name, marker.worktree, marker.port], ["wt-a", "/work/wt-a", result.port]);
  assert.deepEqual(list(root).map(item => [item.name, item.worktree]), [["wt-a", "/work/wt-a"]]);
  mkdirSync(join(root, "unmarked"));
  assert.ok(list(root).some(item => item.unmarked));
  assert.equal(stop({ root, name: "wt-a", binDir: "/pg/bin", exec }), result.dir);
  assert.ok(!existsSync(result.dir));
  assert.ok(calls[0].startsWith("initdb") && calls.some(call => call.startsWith("pg_ctl")));
});

/** A program that ps shows as `args`, at work in `cwd`, and its number left in `data` the way a server leaves it. */
async function program(data, args, cwd = data, name = "/pg/bin/postgres") {
  for (const path of [data, cwd]) mkdirSync(path, { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000); console.log(1)", "--", ...args], { argv0: name, cwd, stdio: ["ignore", "pipe", "ignore"] });
  after(() => child.kill("SIGKILL")); await once(child.stdout, "data");
  writeFileSync(join(data, "postmaster.pid"), `${child.pid}\n${data}\n`); return child;
}
const rootOf = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "tp-"))); after(() => rmSync(root, { recursive: true, force: true })); return root; };
/** Everything as it is, but for pg_ctl: what it was asked, and it ends `child` as a stop does. */
const stopping = (child, data) => { const asked = [];
  return { asked, exec: (file, args, options) => { if (!file.endsWith("pg_ctl")) return execFileSync(file, args, options); asked.push(args.slice(0, 3)); child.kill("SIGKILL"); rmSync(join(data, "postmaster.pid")); return ""; } }; };

test("the server that works in this directory is stopped, however it was started and whatever the locale; the number left there by one that was killed may be somebody else's by now", async () => {
  const names = ["LANG", "LC_ALL", "LC_CTYPE"], before = names.map(name => process.env[name]);
  try {
    for (const locale of [undefined, "C", "en_US.UTF-8"]) {
      for (const name of names) delete process.env[name]; if (locale) process.env.LC_ALL = locale;
      for (const [what, args, elsewhere, name] of [["started", data => ["-D", data, "-p", "1"]], ["started again by pg_ctl restart", () => ["-p", "1"]], ["by a path that is gone", () => ["-D", "/gone/data"]],
        ["another's", () => ["-D", "/srv/real/data"], "real"], ["a name that only begins the same", data => ["-D", `${data}2`], "试 场/wt-a/data2"], ["no server", data => ["-f", `${data}/log`], undefined, "tail"]]) {
        const root = rootOf(), dir = join(root, "试 场", "wt-a"), data = join(dir, "data"), ours = !elsewhere && !name;
        const child = await program(data, args(data), elsewhere ? join(root, elsewhere) : data, name), { asked, exec } = stopping(child, data);
        assert.equal(serverOn(data, exec), ours ? child.pid : null, `${what}, ${locale}`);
        stop({ root: join(root, "试 场"), name: "wt-a", binDir: "/pg/bin", exec });
        assert.deepEqual(asked, ours ? [["-D", data, "stop"]] : [], what); assert.ok(!existsSync(dir)); assert.equal(child.killed, ours, what); child.kill("SIGKILL");
      }
    }
  } finally { names.forEach((name, n) => { if (before[n] === undefined) delete process.env[name]; else process.env[name] = before[n]; }); }
  assert.equal(serverOn(join(tmpdir(), "never-started"), () => assert.fail("nobody to ask about")), null);
});

test("a directory that was moved, or is reached through a link, is still the one its server works in; a copy of it is not", async () => {
  const root = rootOf(), data = join(root, "first", "wt-a", "data"), child = await program(data, ["-D", data]);
  cpSync(join(root, "first"), join(root, "copy"), { recursive: true }); assert.equal(serverOn(join(root, "copy", "wt-a", "data")), null);
  stop({ root: join(root, "copy"), name: "wt-a", binDir: "/pg/bin", exec: (file, args, options) => { assert.ok(!file.endsWith("pg_ctl")); return execFileSync(file, args, options); } });
  renameSync(join(root, "first"), join(root, "second")); symlinkSync(join(root, "second"), join(root, "link"));
  for (const by of ["second", "link"]) assert.equal(serverOn(join(root, by, "wt-a", "data")), child.pid, by);
});

test("a directory is not removed under a server that did not stop, nor when it cannot be found out where it works", async () => {
  const root = rootOf(), data = join(root, "wt-a", "data"), child = await program(data, ["-p", "1"]);
  const exec = (file, args, options) => { if (!file.endsWith("pg_ctl")) return execFileSync(file, args, options); throw new Error("spawn pg_ctl ENOENT"); };
  assert.throws(() => stop({ root, name: "wt-a", binDir: "/wrong", exec }), new RegExp(`${child.pid}.*still runs`)); assert.ok(existsSync(data));
  // No process has this number, so nobody can say where it is.
  writeFileSync(join(data, "postmaster.pid"), "99999999\n");
  for (const [answer, words] of [[() => "/pg/bin/postgres -p 1\n", /cannot be found out/], [() => { throw new Error("spawn ps EPERM"); }, /EPERM/]]) {
    assert.throws(() => stop({ root, name: "wt-a", binDir: "/pg/bin", exec: (file, args, options) => { assert.ok(!file.endsWith("pg_ctl")); return file === "ps" ? answer() : execFileSync(file, args, options); } }), words); assert.ok(existsSync(data));
  }
  // ps says so when there is no such process, and then there is nobody to stop.
  stop({ root, name: "wt-a", binDir: "/pg/bin", exec: (file, args, options) => { assert.ok(!file.endsWith("pg_ctl")); return execFileSync(file, args, options); } }); assert.ok(!existsSync(data));
});

test("the owner marker records the branch of the worktree, or an explicit one, so a scoped reclaim can find the instance after the worktree is gone", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tp-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const exec = (file, args) => (file === "git" ? "feat/some-branch\n" : "");
  const detected = await start({ root, name: "wt-b", worktree: "/work/wt-b", binDir: "/pg/bin", exec });
  assert.equal(JSON.parse(readFileSync(join(detected.dir, MARKER), "utf8")).branch, "feat/some-branch");
  const explicit = await start({ root, name: "wt-c", worktree: "/work/wt-c", branch: "explicit", binDir: "/pg/bin", exec });
  assert.equal(JSON.parse(readFileSync(join(explicit.dir, MARKER), "utf8")).branch, "explicit");
  // detached HEAD, no worktree, or git failing give null rather than a made-up name
  assert.equal(currentBranch("/work/x", () => "HEAD\n"), null);
  assert.equal(currentBranch(null, () => "x"), null);
  assert.equal(currentBranch("/work/x", () => { throw new Error("not a repo"); }), null);
  assert.equal(currentBranch("/work/x", () => "main\n"), "main");
});
