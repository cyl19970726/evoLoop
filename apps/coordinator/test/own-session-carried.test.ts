// A new own Session goes on from another one (docs/architecture/own-sessions.md §4): what that one's worktree has now is there in the new one, committed or not as it was,
// and nothing there is touched. Real git, no database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { carry, dropCarried, dropLostCarried, layOut, makeWorkingCopy, notCarried, unpushed, workingState } from "../src/own-sessions/git.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-carried-"))), at = (...names: string[]) => join(home, ...names);
after(() => rmSync(home, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "protocol.file.allow=always", "-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@example.test", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@example.test", GIT_EDITOR: "true" } }).trimEnd();
const put = (root: string, name: string, text: string) => writeFileSync(join(root, name), text), had = (root: string, name: string) => readFileSync(join(root, name), "utf8");
const refs = (root: string) => git(root, "for-each-ref", "--format=%(refname)", "refs/evoloop");
let n = 0;
/** A repository, and a worktree of it with a commit of its own, as an own Session has it. */
function there() {
  const repository = at(`app${++n}`), cwd = at(`there${n}`); mkdirSync(repository); git(repository, "init", "-q", "-b", "main");
  for (const [name, text] of [["kept", "1"], ["gone", "1"], ["old name", "a line to know it by\n"], ["run.sh", "1"], ["staged", "1"], [".gitignore", "*.log\n"]] as const) put(repository, name, text);
  git(repository, "add", "-A"); git(repository, "commit", "-qm", "start"); git(repository, "worktree", "add", "-q", "-b", `own/${n}`, cwd); put(cwd, "done", "committed there"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "its own");
  return { repository, cwd, branch: `own/${n}`, head: git(cwd, "rev-parse", "HEAD") };
}
const making = (repository: string, id: string, commit: string) => ({ mode: "branch_new" as const, repository, cwd: at(id), branch: `own/${id}`, baseCommit: commit });
const begin = async (repository: string, id: string, commit: string) => { await makeWorkingCopy(making(repository, id, commit)); await layOut(at(id), id); return at(id); };
/** All of it: what a new one that goes on from there has, and what it says it has not. */
const goOn = async ({ repository, cwd, branch }: ReturnType<typeof there>, id: string) => { const here = await begin(repository, id, await carry(cwd, id, branch)); return { here, missing: await notCarried(here) }; };
const status = (cwd: string) => git(cwd, "-c", "core.quotepath=false", "status", "--porcelain", "-uall").split("\n").filter(Boolean).sort();

test("committed there is committed here, not committed there is not committed here; that one is left as it is", async () => {
  const { repository, cwd, branch, head } = there();
  put(cwd, "kept", "changed"); put(cwd, "staged", "in the index"); git(cwd, "add", "staged"); put(cwd, "staged", "and changed again"); rmSync(join(cwd, "gone")); renameSync(join(cwd, "old name"), join(cwd, "new name"));
  chmodSync(join(cwd, "run.sh"), 0o755); mkdirSync(join(cwd, "a dir")); put(cwd, "a dir/新的", "new"); symlinkSync("kept", join(cwd, "link")); put(cwd, "noise.log", "ignored");
  const look = () => [git(cwd, "status", "--porcelain", "-z"), git(cwd, "ls-files", "--stage"), git(cwd, "rev-parse", "HEAD"), git(cwd, "symbolic-ref", "HEAD"), git(cwd, "stash", "list")], before = look();
  assert.equal(await carry(cwd, "new1", branch), head); assert.deepEqual(look(), before, "that one is left alone");
  const here = await begin(repository, "new1", head); assert.equal(await notCarried(here), null, "all of it is here");
  assert.deepEqual([git(here, "rev-parse", "HEAD"), git(here, "symbolic-ref", "--short", "HEAD"), had(here, "done")], [head, "own/new1", "committed there"]);
  assert.equal(git(here, "diff", "--cached", "--name-only"), "", "nothing is staged");
  assert.deepEqual(git(here, "status", "--porcelain", "-uall", "-z").split("\0").filter(Boolean).sort(), [" D gone", " D old name", " M kept", " M run.sh", " M staged", "?? a dir/新的", "?? link", "?? new name"]);
  assert.deepEqual([had(here, "kept"), had(here, "staged"), had(here, "a dir/新的"), readlinkSync(join(here, "link")), lstatSync(join(here, "run.sh")).mode & 0o111, existsSync(join(here, "noise.log"))], ["changed", "and changed again", "new", "kept", 0o111, false]);
  put(here, "kept", "changed here"); assert.equal(had(cwd, "kept"), "changed"); assert.deepEqual(look(), before);
});

test("cut off while it is made, it is made again whole; with nothing uncommitted there, nothing is here; what was kept for it goes", async () => {
  const { repository, cwd, branch, head } = there(); put(cwd, "kept", "changed"); put(cwd, "new", "new"); await carry(cwd, "new2", branch); await begin(repository, "new2", head); put(at("new2"), "half", "of a first try"); rmSync(join(at("new2"), "new"));
  const here = await begin(repository, "new2", head); assert.deepEqual(git(here, "status", "--porcelain").split("\n"), [" M kept", "?? new"]);
  await dropCarried(repository, "new2"); assert.equal(refs(repository), ""); await dropCarried(repository, "new2");
  git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "all of it"); const clean = await carry(cwd, "clean2", branch); assert.equal(clean, git(cwd, "rev-parse", "HEAD")); assert.deepEqual(status(await begin(repository, "clean2", clean)), []);
  await makeWorkingCopy(making(repository, "main2", git(repository, "rev-parse", "main"))); await layOut(at("main2"), "main2"); assert.deepEqual([status(at("main2")), await notCarried(at("main2"))], [[], null], "one that goes on from none");
});

test("what git does not carry is named: a submodule changed inside, one with commits of its own, and a repository made there", async () => {
  const from = there(), { cwd } = from, library = at("library"); mkdirSync(library); git(library, "init", "-q", "-b", "main"); put(library, "f", "1"); git(library, "add", "-A"); git(library, "commit", "-qm", "library");
  for (const name of ["edited", "ahead", "as it was"]) git(cwd, "submodule", "add", "-q", "--name", name, library, name); git(cwd, "commit", "-qam", "submodules");
  put(cwd, "edited/f", "2"); put(cwd, "ahead/f", "2"); git(join(cwd, "ahead"), "commit", "-qam", "only here"); mkdirSync(join(cwd, "made")); git(join(cwd, "made"), "init", "-q"); put(cwd, "made/f", "1");
  assert.match((await goOn(from, "new3")).missing!, /^没带过来：ahead、edited、made。那是单独的仓库/);
});

test("a rebase half done there is refused, nothing is kept; a merge half done comes as files, and that is said", async () => {
  const from = there(), { repository, cwd, branch } = from; put(repository, "kept", "main's"); git(repository, "commit", "-qam", "main's"); put(cwd, "kept", "its own"); git(cwd, "commit", "-qam", "its own again");
  assert.throws(() => git(cwd, "rebase", "main")); await assert.rejects(carry(cwd, "new4", branch), (error: Error & { code?: string }) => error.code === "INVALID_STATE" && /变基/.test(error.message)); assert.equal(refs(repository), "");
  git(cwd, "rebase", "--abort"); assert.throws(() => git(cwd, "merge", "main")); const { here, missing } = await goOn(from, "new4"); assert.match(missing!, /^那边有一次合并没做完/);
  assert.match(had(here, "kept"), /<<<<<<< /); assert.ok(git(cwd, "rev-parse", "MERGE_HEAD"), "still half done there");
});

test("what was kept for a Session that never came to be goes after a day; one that still waits for its own keeps it", async () => {
  const { repository, cwd } = there(); for (const id of ["waits", "never"]) await carry(cwd, id, null); const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);
  await dropLostCarried(repository, new Set(["waits"]), later(1)); assert.equal(refs(repository).split("\n").length, 2); await dropLostCarried(repository, new Set(["waits"]), later(25)); assert.equal(refs(repository), "refs/evoloop/carried/waits");
});

test("commits that one had not pushed count here too; what the main line has does not, and once pushed none does", async () => {
  const { repository, cwd } = there(), hub = at("hub5.git"); git(repository, "init", "-q", "--bare", hub); git(repository, "remote", "add", "origin", hub); git(repository, "push", "-q", "origin", "main");
  const commit = await carry(cwd, "new5", null), here = await begin(repository, "new5", commit), count = (base: string) => unpushed(here, "own/new5", base);
  assert.equal(await count(commit), 1); put(here, "more", "1"); git(here, "add", "-A"); git(here, "commit", "-qm", "more"); assert.equal(await count(commit), 2);
  assert.equal(await count(git(repository, "rev-parse", "main")), 2, "as one from the main line counts"); git(here, "push", "-q", "origin", "HEAD:refs/heads/own/new5"); assert.equal(await count(commit), 0);
});

test("what did not get here is named, whatever git had against it: outside of a sparse checkout, where a submodule points, one that was added", async () => {
  const library = at("library6"); mkdirSync(library); git(library, "init", "-q", "-b", "main"); put(library, "f", "1"); git(library, "add", "-A"); git(library, "commit", "-qm", "one"); put(library, "f", "2"); git(library, "commit", "-qam", "two");
  const from = there(), { cwd } = from; git(cwd, "submodule", "add", "-q", library, "moved"); git(join(cwd, "moved"), "checkout", "-q", "HEAD~1"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "at one");
  git(join(cwd, "moved"), "checkout", "-q", "main"); git(cwd, "submodule", "add", "-q", library, "added"); put(cwd, "kept", "changed"); let now = await goOn(from, "new6");
  assert.equal(now.missing, "没带过来：added、moved，还在原来那个会话的目录里。"); assert.deepEqual(status(now.here), [" M .gitmodules", " M kept"]);
  const sparse = there(); mkdirSync(join(sparse.cwd, "far")); put(sparse.cwd, "far/old", "1"); git(sparse.cwd, "add", "-A"); git(sparse.cwd, "commit", "-qm", "far"); git(sparse.repository, "sparse-checkout", "set", "--cone", "near");
  put(sparse.cwd, "far/old", "2"); put(sparse.cwd, "far/new", "1"); put(sparse.cwd, "kept", "changed"); now = await goOn(sparse, "new7");
  assert.equal(now.missing, "没带过来：far/new、far/old，还在原来那个会话的目录里。"); assert.deepEqual(status(now.here), [" M kept"]);
});

test("where git checks submodules out by itself (submodule.recurse), one that points elsewhere there is named, and all else is here", async () => {
  const library = at("library12"); mkdirSync(library); git(library, "init", "-q", "-b", "main"); put(library, "f", "1"); git(library, "add", "-A"); git(library, "commit", "-qm", "one"); put(library, "f", "2"); git(library, "commit", "-qam", "two");
  const from = there(), { repository, cwd } = from; git(repository, "submodule", "add", "-q", library, "moved"); git(join(repository, "moved"), "checkout", "-q", "HEAD~1"); git(repository, "add", "-A"); git(repository, "commit", "-qm", "at one");
  git(cwd, "merge", "-q", "--no-edit", "main"); git(cwd, "submodule", "update", "-q", "--init"); git(join(cwd, "moved"), "checkout", "-q", "main"); git(repository, "config", "submodule.recurse", "true"); put(cwd, "kept", "changed");
  const { here, missing } = await goOn(from, "new12"); assert.deepEqual([missing, had(here, "kept"), status(here)], ["没带过来：moved，还在原来那个会话的目录里。", "changed", [" M kept"]]);
});

test("what is ignored and was added all the same is here, and git knows of it here too", async () => {
  const from = there(); put(from.cwd, "a [b].log", "wanted"); put(from.cwd, "other.log", "not wanted"); git(from.cwd, "add", "-f", "--", ":(literal)a [b].log"); const { here, missing } = await goOn(from, "new8");
  assert.deepEqual([missing, had(here, "a [b].log"), existsSync(join(here, "other.log")), status(here), (await workingState(here)).changes.files], [null, "wanted", false, [' A "a [b].log"'], 1]);
});

test("that one stands on something older than its branch, or on another one: what the branch has beyond that is said", async () => {
  const from = there(), { cwd } = from; for (const name of ["two", "three"]) { put(cwd, name, "1"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", name); }
  git(cwd, "checkout", "-q", "HEAD~2"); const { here, missing } = await goOn(from, "new9");
  assert.equal(missing, `那边没停在自己分支的最后，${from.branch} 上还有 2 个提交没带过来。`); assert.equal(existsSync(join(here, "three")), false);
  git(cwd, "checkout", "-q", from.branch); git(cwd, "switch", "-q", "-c", "beside"); put(cwd, "four", "1"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "four"); assert.equal((await goOn(from, "newer9")).missing, null, "beyond it, and nothing is left out");
});

test("what git put aside before a merge that is not done is said; so is a conflict that is no merge", async () => {
  const from = there(), { repository, cwd } = from; put(repository, "kept", "main's"); git(repository, "commit", "-qam", "main's"); put(cwd, "kept", "its own"); git(cwd, "commit", "-qam", "its own again");
  put(cwd, "staged", "not committed"); assert.throws(() => git(cwd, "merge", "--autostash", "main"));
  assert.equal((await goOn(from, "new10")).missing, "那边合并以前先收起来的改动没带过来，还在原来那个会话的目录里。那边有一次合并没做完：改到一半的文件带过来了，合并要重新做。");
  git(cwd, "merge", "--abort"); assert.equal(had(cwd, "staged"), "not committed"); git(cwd, "stash", "-q"); put(cwd, "staged", "another"); git(cwd, "commit", "-qam", "another"); assert.throws(() => git(cwd, "stash", "pop"));
  assert.equal((await goOn(from, "newer10")).missing, "那边有冲突没解完，文件带着冲突的记号过来了。");
});

test("a file git takes for changed as soon as it is checked out keeps nothing from being made; the index there is not written", async () => {
  const from = there(), { cwd } = from; put(cwd, "crlf.txt", "one\r\ntwo\r\n"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "as it came"); put(cwd, ".gitattributes", "*.txt text\n"); git(cwd, "add", ".gitattributes"); git(cwd, "commit", "-qm", "text from now on");
  put(cwd, "kept", "changed"); utimesSync(join(cwd, "staged"), 1, 1); const index = git(cwd, "rev-parse", "--path-format=absolute", "--git-path", "index"), before = [readFileSync(index).toString("hex"), statSync(index).mtimeMs];
  const commit = await carry(cwd, "new11", from.branch); assert.deepEqual([readFileSync(index).toString("hex"), statSync(index).mtimeMs], before); const here = await begin(from.repository, "new11", commit);
  assert.deepEqual([had(here, "kept"), await notCarried(here)], ["changed", null]);
});

test("a file that is here is not named for the way git would store it now; one that is here with something else in it is", async () => {
  // Whether git takes such a file for changed hangs on the times of the file and of its index: here it does on this side alone, always.
  const from = there(), { cwd } = from, bin = at("bin"), path = process.env.PATH, real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  put(cwd, "crlf.txt", "one\r\ntwo\r\n"); put(cwd, "run.txt", "one\r\n"); chmodSync(join(cwd, "run.txt"), 0o755); put(cwd, "cut.txt", "one\r\ntwo\r\n"); for (const name of ["crlf.txt", "run.txt", "cut.txt"]) utimesSync(join(cwd, name), 1, 1);
  git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "as it came"); put(cwd, ".gitattributes", "*.txt text\n"); git(cwd, "add", ".gitattributes"); git(cwd, "commit", "-qm", "text from now on");
  mkdirSync(bin); writeFileSync(join(bin, "git"), `#!/bin/sh
case "$*" in *"read-tree --reset"*) '${real}' "$@" || exit; printf 'one\\r\\n' > cut.txt; touch -t 200101010101 crlf.txt run.txt; exit;; esac
exec '${real}' "$@"
`, { mode: 0o755 });
  const commit = await carry(cwd, "stored12", from.branch); process.env.PATH = `${bin}:${path}`;
  try { const here = await begin(from.repository, "stored12", commit); assert.deepEqual([had(here, "crlf.txt"), await notCarried(here)], ["one\r\ntwo\r\n", "没带过来：cut.txt，还在原来那个会话的目录里。"]); } finally { process.env.PATH = path; }
});
