import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { dirname } from "node:path";

export class GitError extends Error {
  constructor(readonly command: string, readonly code: number | null, message: string) { super(`git ${command}: ${message || `exit ${code}`}`); this.name = "GitError"; }
}
export interface GitOptions {
  cwd: string; env?: Record<string, string>; input?: string | Buffer;
  /** Exit codes that are an answer, not a failure. Default: only 0. */
  answers?: number[]; timeoutMs?: number; maxBytes?: number;
}
export interface GitAnswer { code: number; out: Buffer; text: string }

/** Nothing of the service's own environment (tokens, database address, GIT_*) reaches git or a filter the repository names. */
const plain = (): Record<string, string> => {
  const env: Record<string, string> = { LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  for (const name of ["PATH", "HOME", "TMPDIR"]) { const value = process.env[name]; if (value) env[name] = value; }
  return env;
};
/**
 * For every command that tells what differs between two trees. With an index at hand git takes a file whose size and time are still as recorded from the
 * working tree instead of from the tree it was asked about (`diff-tree` always, `diff` once a submodule moved): what it says is then of now and not of then,
 * and a file that is cut short while git reads it ends git with SIGBUS. Attributes are still read from the working tree.
 */
export const NO_INDEX = { GIT_INDEX_FILE: "/nonexistent/evoloop-index" } as const;
/** The command itself, after what is only set for it. */
export const commandOf = (args: readonly string[]): string => { let first = 0; while (args[first] === "-c") first += 2; return args[first] ?? "git"; };
const fixed = ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];

/** One git command without a shell. A command that takes too long is ended together with what it started and is still in its group. */
export function git(args: string[], options: GitOptions): Promise<GitAnswer> {
  const { answers = [0], timeoutMs = 60_000, maxBytes = 64 * 1024 * 1024 } = options;
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...fixed, ...args], { cwd: options.cwd, env: { ...plain(), ...options.env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const name = commandOf(args), out: Buffer[] = []; let size = 0, words = "", stopped: string | null = null, gone = false, closed = false;
    // The number of a group is not given out while anybody is left in it. Once nobody is, it may be another program's, and is not signalled again:
    // git may be over long before its output is, which one that went off on its own can hold open.
    const left = () => { if (!gone) try { process.kill(-child.pid!, 0); } catch { gone = true; } return !gone; };
    const watch = () => { if (!closed && left()) setTimeout(watch, 50).unref(); };
    child.on("exit", watch);
    const stop = (why: string) => { stopped ??= why; if (left()) try { process.kill(-child.pid!, "SIGKILL"); } catch { gone = true; } };
    const timer = setTimeout(() => stop(`no answer within ${timeoutMs} ms`), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > maxBytes) stop("answer too large"); else out.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { if (words.length < 2000) words += chunk.toString("utf8"); });
    child.stdin.on("error", () => undefined);
    child.on("error", error => { clearTimeout(timer); reject(new GitError(name, null, error.message)); });
    child.on("close", (code, signal) => {
      clearTimeout(timer); closed = true;
      if (stopped || code === null || !answers.includes(code)) { reject(new GitError(name, code, stopped ?? [signal && `ended by ${signal}`, words.trim().slice(0, 500)].filter(Boolean).join(": "))); return; }
      const all = Buffer.concat(out);
      resolve({ code, out: all, get text() { return all.toString("utf8"); } });
    });
    child.stdin.end(options.input);
  });
}
/** The fields of a `-z` answer. */
export const fields = (text: string): string[] => { const all = text.split("\0"); if (all.at(-1) === "") all.pop(); return all; };

const readable = (directory: string) => readdir(directory).then(() => true, () => false);
/** A working directory neither there nor removed: its disk may not be connected, or nobody may read it. One that somebody removed leaves the directory around it. */
export async function outOfReach(directory: string): Promise<boolean> {
  if (await readable(directory)) return false;
  const missing = await stat(directory).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
  return !missing || !await readable(dirname(directory));
}
