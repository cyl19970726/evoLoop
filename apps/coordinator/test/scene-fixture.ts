import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { Shadow } from "../src/scene/shadow.js";
import { TurnMarks } from "../src/scene/turns.js";

const who = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
/** A real repository with a worktree of its own, as an own Session gets it, and the private copies beside it. */
export function sceneWorld(t: TestContext, files: Record<string, string> = { "a.txt": lines(30), "b.txt": lines(30) }, limits?: { fileBytes: number; newBytes: number }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "scene-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, "main"), wt = join(root, "wt"), notes: string[] = [];
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...who } });
  const put = (path: string, text: string | Buffer) => { mkdirSync(dirname(join(wt, path)), { recursive: true }); writeFileSync(join(wt, path), text); };
  mkdirSync(main); git(main, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(main, path)), { recursive: true }); writeFileSync(join(main, path), text); }
  git(main, "add", "-A"); git(main, "commit", "-qm", "base"); git(main, "worktree", "add", "-q", "-b", "work", wt);
  const shadow = new Shadow(wt, join(root, "state", "s"), limits);
  const marks = () => new TurnMarks(shadow, { now: () => new Date().toISOString(), note: words => { notes.push(words); } });
  return { root, main, wt, shadow, marks, notes, put, git: (...args: string[]) => git(wt, ...args), read: (path: string) => readFileSync(join(wt, path), "utf8"),
    /** Everything of theirs that must never change: refs, index, objects. */
    theirs: () => [git(wt, "for-each-ref"), git(wt, "ls-files", "-s"), git(wt, "count-objects", "-v"), git(wt, "symbolic-ref", "HEAD")].join("\n") };
}
export const lines = (n: number) => `${Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n")}\n`;
