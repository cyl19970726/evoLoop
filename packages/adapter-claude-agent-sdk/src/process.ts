import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

export interface ProcessHooks {
  /**
   * Called synchronously immediately before a top-level user message line reaches the child's stdin.
   * Returning false suppresses that write: the prompt then provably never reached the native process.
   */
  beforeUserWrite(): boolean;
  onPid?(pid: number): void;
}

/** The children in whose group nobody was left at some time. */
const empty = new WeakSet<ChildProcess>();
/** The number of a group is not given out while anybody is left in it. Once nobody is, it may be another program's, so it is not asked about again. */
function left(child: ChildProcess): boolean {
  if (!child.pid || empty.has(child)) return false;
  try { process.kill(-child.pid, 0); return true; } catch { empty.add(child); return false; }
}
/** What a child leaves in its group when it exits may end at any time after. */
function watchGroup(child: ChildProcess): void {
  const look = (ms: number): void => { if (left(child)) setTimeout(look, ms, Math.min(ms * 2, 1_000)).unref(); };
  child.once("exit", () => look(50));
}

/** Signal the child's whole process group (tools it started included) while anybody is left in it; else the child alone, which does nothing once it exited. */
export function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== "win32" && left(child)) {
    try { process.kill(-child.pid!, signal); return; } catch { /* it ended meanwhile; try the child */ }
  }
  try { child.kill(signal); } catch { /* already exited */ }
}

/** Ends a child and what it started, and waits until it is gone; false when even SIGKILL did not end it in time. */
export async function endGroup(child: ChildProcess, graceMs = 3_000): Promise<boolean> {
  if (!child.pid) return true;
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  const exit = (ms: number) => gone() ? Promise.resolve(true) : new Promise<boolean>(done => {
    const timer = setTimeout(() => { child.off("exit", left); done(false); }, ms);
    const left = () => { clearTimeout(timer); done(true); };
    child.once("exit", left);
  });
  signalGroup(child, "SIGTERM");
  const ended = await exit(graceMs);
  // Also after a clean exit: a command it had started may still be running in its group.
  signalGroup(child, "SIGKILL");
  return ended || exit(2_000);
}

/** True when the chunk may carry a user message. A chunk that cannot be parsed is treated as one. */
export function carriesUserMessage(chunk: unknown): boolean {
  const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : null;
  if (text === null) return true;
  return text.split("\n").some(line => {
    if (!line.trim()) return false;
    try {
      const value = JSON.parse(line) as { type?: unknown };
      return value?.type === "user";
    } catch { return true; }
  });
}

/**
 * Spawn the Claude Code CLI for one SDK query. The child gets its own process group so a stop reaches every
 * tool it started, its stderr is drained (never stored: it can carry prompts or paths), and every stdin write
 * that carries the user message passes through `beforeUserWrite`, which is the adapter's not-sent proof.
 */
export function spawnClaudeProcess(options: SpawnOptions, hooks: ProcessHooks): ChildProcessWithoutNullStreams {
  const child = spawn(options.command, options.args, {
    cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32", windowsHide: true,
  });
  if (!child.stdout) {
    // No room for another open file: node gives a child without pipes, and says why only afterwards. Unheard, that ends the service.
    child.on("error", () => undefined);
    throw new Error("Claude Code could not be started");
  }
  if (process.platform !== "win32") watchGroup(child);
  if (child.pid) hooks.onPid?.(child.pid);
  // Whoever reads what it says hears of it too; heard by nobody, it would end the service.
  child.stdout.on("error", () => undefined);
  child.stderr.on("error", () => undefined);
  child.stderr.resume();
  const write = child.stdin.write.bind(child.stdin) as (chunk: unknown, ...rest: unknown[]) => boolean;
  child.stdin.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
    if (carriesUserMessage(chunk) && !hooks.beforeUserWrite()) {
      const callback = rest.find((value): value is (error?: Error | null) => void => typeof value === "function");
      if (callback) queueMicrotask(() => callback(new Error("prompt withdrawn before write")));
      return true;
    }
    return write(chunk, ...rest);
  }) as typeof child.stdin.write;
  const stop = () => signalGroup(child, "SIGTERM");
  if (options.signal.aborted) stop();
  else options.signal.addEventListener("abort", stop, { once: true });
  return child;
}
