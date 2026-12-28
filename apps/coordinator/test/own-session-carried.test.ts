// A new own Session goes on from another one (docs/architecture/own-sessions.md §2): what that one's worktree has now is there in the new one, committed or not as it was,
// and nothing there is touched. Real git, no database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { carry, dropCarried, dropLostCarried, layOut, makeWorkingCopy, unpushed } from "../src/own-sessions/git.js";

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
  return { repository, cwd, head: git(cwd, "rev-parse", "HEAD") };
}
const making = (repository: string, id: string, commit: string) => ({ mode: "branch_new" as const, repository, cwd: at(id), branch: `own/${id}`, baseCommit: commit });
let missing: string | null = null;
const begin = async (repository: string, id: string, commit: string) => { await makeWorkingCopy(making(repository, id, commit)); missing = await layOut(at(id), id); return at(id); };

test("committed there is committed here, not committed there is not committed here; that one is left as it is", async () => {
  const { repository, cwd, head } = there();
  put(cwd, "kept", "changed"); put(cwd, "staged", "in the index"); git(cwd, "add", "staged"); put(cwd, "staged", "and changed again"); rmSync(join(cwd, "gone")); renameSync(join(cwd, "old name"), join(cwd, "new name"));
  chmodSync(join(cwd, "run.sh"), 0o755); mkdirSync(join(cwd, "a dir")); put(cwd, "a dir/新的", "new"); symlinkSync("kept", join(cwd, "link")); put(cwd, "noise.log", "ignored");
  const look = () => [git(cwd, "status", "--porcelain", "-z"), git(cwd, "ls-files", "--stage"), git(cwd, "rev-parse", "HEAD"), git(cwd, "symbolic-ref", "HEAD"), git(cwd, "stash", "list")], before = look();
  const kept = await carry(cwd, "new1"); assert.deepEqual([kept.commit, kept.missing], [head, null]); assert.deepEqual(look(), before, "that one is left alone");
  const here = await begin(repository, "new1", kept.commit);
  assert.deepEqual([git(here, "rev-parse", "HEAD"), git(here, "symbolic-ref", "--short", "HEAD"), had(here, "done")], [head, "own/new1", "committed there"]);
  assert.equal(git(here, "diff", "--cached", "--name-only"), "", "nothing is staged");
  assert.deepEqual(git(here, "status", "--porcelain", "-uall", "-z").split("\0").filter(Boolean).sort(), [" D gone", " D old name", " M kept", " M run.sh", " M staged", "?? a dir/新的", "?? link", "?? new name"]);
  assert.deepEqual([had(here, "kept"), had(here, "staged"), had(here, "a dir/新的"), readlinkSync(join(here, "link")), lstatSync(join(here, "run.sh")).mode & 0o111, existsSync(join(here, "noise.log"))], ["changed", "and changed again", "new", "kept", 0o111, false]);
  put(here, "kept", "changed here"); assert.equal(had(cwd, "kept"), "changed"); assert.deepEqual(look(), before);
});

test("cut off while it is made, it is made again whole; with nothing uncommitted there, nothing is here; what was kept for it goes", async () => {
  const { repository, cwd, head } = there(); put(cwd, "kept", "changed"); put(cwd, "new", "new"); await carry(cwd, "new2"); await begin(repository, "new2", head); put(at("new2"), "half", "of a first try"); rmSync(join(at("new2"), "new"));
  const here = await begin(repository, "new2", head); assert.deepEqual(git(here, "status", "--porcelain").split("\n"), [" M kept", "?? new"]);
  await dropCarried(repository, "new2"); assert.equal(refs(repository), ""); await dropCarried(repository, "new2");
  git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "all of it"); const clean = await carry(cwd, "clean2"); assert.equal(clean.commit, git(cwd, "rev-parse", "HEAD")); assert.equal(git(await begin(repository, "clean2", clean.commit), "status", "--porcelain"), "");
  await makeWorkingCopy(making(repository, "main2", git(repository, "rev-parse", "main"))); await layOut(at("main2"), "main2"); assert.equal(git(at("main2"), "status", "--porcelain"), "", "one that goes on from none");
});

test("what git does not carry is named: a submodule changed inside, one with commits of its own, and a repository made there", async () => {
  const { repository, cwd } = there(), library = at("library"); mkdirSync(library); git(library, "init", "-q", "-b", "main"); put(library, "f", "1"); git(library, "add", "-A"); git(library, "commit", "-qm", "library");
  for (const name of ["edited", "ahead", "as it was"]) git(cwd, "submodule", "add", "-q", "--name", name, library, name); git(cwd, "commit", "-qam", "submodules");
  put(cwd, "edited/f", "2"); put(cwd, "ahead/f", "2"); git(join(cwd, "ahead"), "commit", "-qam", "only here"); mkdirSync(join(cwd, "made")); git(join(cwd, "made"), "init", "-q"); put(cwd, "made/f", "1");
  const kept = await carry(cwd, "new3"); assert.match(kept.missing!, /^没带过来：ahead、edited、made。/); await begin(repository, "new3", kept.commit); assert.equal(missing, kept.missing, "also when the service was stopped in between");
});

test("a rebase half done there is refused, nothing is kept; a merge half done comes as files, and that is said", async () => {
  const { repository, cwd } = there(); put(repository, "kept", "main's"); git(repository, "commit", "-qam", "main's"); put(cwd, "kept", "its own"); git(cwd, "commit", "-qam", "its own again");
  assert.throws(() => git(cwd, "rebase", "main")); await assert.rejects(carry(cwd, "new4"), (error: Error & { code?: string }) => error.code === "INVALID_STATE" && /变基/.test(error.message)); assert.equal(refs(repository), "");
  git(cwd, "rebase", "--abort"); assert.throws(() => git(cwd, "merge", "main")); const { commit, missing } = await carry(cwd, "new4"); assert.match(missing!, /^那边有一次合并没做完/);
  assert.match(had(await begin(repository, "new4", commit), "kept"), /<<<<<<< /); assert.ok(git(cwd, "rev-parse", "MERGE_HEAD"), "still half done there");
});

test("what was kept for a Session that never came to be goes after a day; one that still waits for its own keeps it", async () => {
  const { repository, cwd } = there(); for (const id of ["waits", "never"]) await carry(cwd, id); const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);
  await dropLostCarried(repository, new Set(["waits"]), later(1)); assert.equal(refs(repository).split("\n").length, 2); await dropLostCarried(repository, new Set(["waits"]), later(25)); assert.equal(refs(repository), "refs/evoloop/carried/waits");
});

test("commits that one had not pushed count here too; what the main line has does not, and once pushed none does", async () => {
  const { repository, cwd } = there(), hub = at("hub5.git"); git(repository, "init", "-q", "--bare", hub); git(repository, "remote", "add", "origin", hub); git(repository, "push", "-q", "origin", "main");
  const { commit } = await carry(cwd, "new5"), here = await begin(repository, "new5", commit), count = (base: string) => unpushed(here, "own/new5", base);
  assert.equal(await count(commit), 1); put(here, "more", "1"); git(here, "add", "-A"); git(here, "commit", "-qm", "more"); assert.equal(await count(commit), 2);
  assert.equal(await count(git(repository, "rev-parse", "main")), 2, "as one from the main line counts"); git(here, "push", "-q", "origin", "HEAD:refs/heads/own/new5"); assert.equal(await count(commit), 0);
});
