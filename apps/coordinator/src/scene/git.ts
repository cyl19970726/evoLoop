import { spawn } from "node:child_process";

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
const fixed = ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];

/** One git command without a shell. A command that takes too long is ended together with what it started. */
export function git(args: string[], options: GitOptions): Promise<GitAnswer> {
  const { answers = [0], timeoutMs = 60_000, maxBytes = 64 * 1024 * 1024 } = options;
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...fixed, ...args], { cwd: options.cwd, env: { ...plain(), ...options.env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
    // The command itself, after what is only set for it.
    let first = 0; while (args[first] === "-c") first += 2;
    const name = args[first] ?? args[0]!, out: Buffer[] = []; let size = 0, words = "", stopped: string | null = null;
    const stop = (why: string) => { stopped ??= why; try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); } };
    const timer = setTimeout(() => stop(`no answer within ${timeoutMs} ms`), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > maxBytes) stop("answer too large"); else out.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { if (words.length < 2000) words += chunk.toString("utf8"); });
    child.stdin.on("error", () => undefined);
    child.on("error", error => { clearTimeout(timer); reject(new GitError(name, null, error.message)); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (stopped || code === null || !answers.includes(code)) { reject(new GitError(name, code, stopped ?? [signal && `ended by ${signal}`, words.trim().slice(0, 500)].filter(Boolean).join(": "))); return; }
      const all = Buffer.concat(out);
      resolve({ code, out: all, get text() { return all.toString("utf8"); } });
    });
    child.stdin.end(options.input);
  });
}
/** The fields of a `-z` answer. */
export const fields = (text: string): string[] => { const all = text.split("\0"); if (all.at(-1) === "") all.pop(); return all; };
