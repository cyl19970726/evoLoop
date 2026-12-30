// Whether pull requests can be opened from here is asked before anything is stopped, said or pushed (docs/architecture/own-sessions.md §7). Without a service.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { gitHubLogin, LOGIN_ENDED } from "../src/own-sessions/git.js";
import { GitHubLogins } from "../src/own-sessions/github-login.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-gh-login-"))), bin = join(home, "bin"), repository = join(home, "repo"), path = process.env.PATH;
mkdirSync(bin); mkdirSync(repository);
after(() => { process.env.PATH = path; rmSync(home, { recursive: true, force: true }); });
const gh = (script: string) => { writeFileSync(join(bin, "gh"), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, "gh"), 0o755); process.env.PATH = `${bin}:/usr/bin:/bin`; };

test("what gh does when it is asked for one pull request says whether it is logged in; what it cannot tell is not taken for that", async () => {
  gh(`[ "$*" = 'pr list --limit=1 --json=number' ] && [ "$(pwd -P)" = '${repository}' ] && echo '[]'`); assert.equal(await gitHubLogin(repository), null);
  gh("echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4"); assert.equal(await gitHubLogin(repository), "服务那台电脑没登录 GitHub，提不了 PR。");
  gh("echo 'HTTP 401: Bad credentials (https://api.github.com/graphql)' >&2; exit 1"); assert.equal(await gitHubLogin(repository), "服务那台电脑的 GitHub 登录失效了，要重新登录才能提 PR。");
  for (const other of ["error connecting to api.github.com", "HTTP 403: rate limit exceeded", "none of the git remotes point to a known GitHub host"]) { gh(`echo '${other}' >&2; exit 1`); await assert.rejects(gitHubLogin(repository), (error: Error & { code?: unknown }) => error.message.includes(other) && error.code === 1); }
  gh("exec sleep 30"); await assert.rejects(gitHubLogin(repository, undefined, 200), (error: { code?: unknown }) => typeof error.code !== "number");
  process.env.PATH = join(home, "nothing"); assert.equal(await gitHubLogin(repository), "服务那台电脑没装 GitHub 的命令行 gh，提不了 PR。");
  await assert.rejects(gitHubLogin(join(home, "gone")), "a directory that is not there says nothing about gh");
});

test("asked again by itself, soon where it is not logged in; told once when it changes; what cannot be told leaves what was known", async () => {
  let now = 0, says: () => Promise<string | null> = async () => "没登录"; const asked: string[] = [];
  const logins = new GitHubLogins({ signal: new AbortController().signal, clock: () => now, ask: async one => { asked.push(one); return says(); } });
  const changed = () => [...logins.takeChanged()], record = (over: Partial<OwnSessionRecord> = {}) => ({ state: "open", branch: "b", repository: { id: "app", name: "app", path: "/r" }, ...over }) as OwnSessionRecord;
  const look = async (...records: OwnSessionRecord[]) => { logins.look(records); logins.look(records); await logins.drain(); return asked.length; };
  assert.equal(logins.why(record()), null, "not known yet");
  assert.equal(await look(record({ state: "ended" }), record({ branch: null }), record({ repository: null })), 0);
  assert.equal(await look(record(), record()), 1); assert.equal(logins.why(record()), "没登录"); assert.deepEqual([changed(), changed()], [["/r"], []]);
  for (const none of [{ state: "ended" as const }, { branch: null }]) assert.equal(logins.why(record(none)), null);
  assert.equal(await look(record()), 1); now += 30_000; assert.equal(await look(record()), 2); assert.deepEqual(changed(), [], "nothing new");
  says = async () => { throw new Error("no network"); }; now += 30_000; await look(record()); assert.equal(logins.why(record()), "没登录"); assert.equal(await logins.ask("/r"), null, "it is tried, as nobody knows");
  says = async () => null; assert.equal(await logins.ask("/r"), null); assert.equal(logins.why(record()), null); assert.deepEqual(changed(), ["/r"]);
  // It ran and failed for something else: it is logged in by now, and there. That its login ended may still be so.
  const failed = async () => { throw Object.assign(new Error("Could not resolve to a Repository"), { code: 1 }); };
  for (const [why, then] of [["没登录", null], [LOGIN_ENDED, LOGIN_ENDED]]) { says = async () => why!; await logins.ask("/r"); changed(); says = failed; assert.equal(await logins.ask("/r"), null); assert.deepEqual([logins.why(record()), changed()], [then, then ? [] : ["/r"]]); }
  says = async () => null; await logins.ask("/r");
  const before = asked.length; now += 60_000; assert.equal(await look(record()), before); now += 600_000; assert.equal(await look(record()), before + 1);
});
