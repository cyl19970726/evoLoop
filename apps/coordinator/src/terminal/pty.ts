// The pseudo-terminal under an owner's terminal: node-pty, an optional dependency loaded on first use, and the clean environment a shell
// starts from. A machine where it did not install, or cannot run, says so; nothing else depends on it.
import { accessSync, chmodSync, constants, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

export interface PtyProcess {
  pid: number; process: string;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void; resize(cols: number, rows: number): void; kill(signal?: string): void;
}
export type SpawnPty = (file: string, args: string[], options: { cols: number; rows: number; cwd: string; env: Record<string, string>; name: string; encoding: "utf8" }) => PtyProcess;

let loaded: { spawn: SpawnPty } | { problem: string } | null = null;
/**
 * node-pty, or why it cannot be used. Its macOS prebuilds ship `spawn-helper` without the execute bit (1.1.0): every spawn fails with
 * "posix_spawnp failed" until it is set, so it is set here once, before the first spawn.
 */
export function loadPty(): { spawn: SpawnPty } | { problem: string } {
  if (loaded) return loaded;
  const require = createRequire(import.meta.url);
  try {
    const main = require.resolve("node-pty");
    const helper = join(dirname(main), "..", "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    try {
      statSync(helper);
      try { accessSync(helper, constants.X_OK); } catch { chmodSync(helper, 0o755); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return loaded = { problem: `终端组件不能用：spawn-helper 加不上执行权限（${(error as Error).message.slice(0, 120)}）` };
    }
    const pty = require("node-pty") as { spawn: SpawnPty };
    return loaded = { spawn: pty.spawn };
  } catch (error) {
    return loaded = { problem: `终端组件没装上（node-pty：${(error as Error).message.split("\n")[0]!.slice(0, 160)}）` };
  }
}
/** For tests: a stand-in pty, or forget the one loaded. */
export function setPtyForTests(value: { spawn: SpawnPty } | { problem: string } | null): void { loaded = value; }

/** Shells the re-run wrapper can drive (POSIX `-c` and `-l`); anything else runs it under zsh, then becomes the owner's own shell. */
const POSIX_SHELLS = new Set(["zsh", "bash", "sh", "dash", "ksh"]);

/**
 * What a terminal's shell starts with: nothing of the service's own (no EVOLOOP_* setting or token, no database address, no integrations
 * path, no NODE_OPTIONS or npm_*, no SSH agent). The login shell then reads the owner's own profile, as a new terminal window would.
 */
export function cleanEnvironment(from: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR"]) { const value = from[key]; if (value) env[key] = value; }
  for (const [key, value] of Object.entries(from)) if (value && (key === "LANG" || key.startsWith("LC_"))) env[key] = value;
  env.LANG ??= "en_US.UTF-8";
  env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

/** A word for `sh`, quoted as it is. */
const quoted = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

/**
 * The program and arguments a terminal starts, always under a small `sh` that holds the terminal (it is the session leader) and outlives the
 * shell: when the shell exits it prints a marker carrying `nonce` and waits. Until the service has ended what the shell left behind, the
 * terminal device is still this terminal's, so a job the shell let go (`nohup … & disown`: no longer its child, its session unknown to
 * macOS's ps) is still found on it, and no new terminal window can have the same device yet. Inside: plain, the owner's login shell,
 * interactive. With a command (a re-run): the login shell runs
 * it as typed, prints its exit code and an invisible marker carrying `nonce` (so a command's own output cannot pass for it), then becomes the
 * interactive shell in the same terminal. The command goes in through the environment, never into the script's text.
 */
export function shellLaunch(shell: string | undefined, command: string | null, nonce: string): { file: string; args: string[]; extraEnv: Record<string, string> } {
  const owner = shell && shell.startsWith("/") ? shell : "/bin/zsh";
  // Ctrl-C or Ctrl-\ reach the whole foreground group: during a re-run that is the holder, the script and the command. The holder and the
  // script only note it (a trap that runs `:`, so what they start still gets the default and stops); the command stops, its code (130,
  // 131) is reported, the terminal stays. The command runs in a subshell, where the default is back, so a loop the shell runs itself stops
  // too (a `cd` in it no longer carries into the shell that follows). An interactive shell takes a process group of its own, so this only
  // matters for a re-run.
  // The holder's own messages go nowhere: when the shell is killed (kill -9) it would print "Killed: 9" (bash: with this whole script, its
  // random string included) onto the page. The shell gets the terminal's stderr back in a subshell that then becomes it: dash applies a
  // command's own redirections in the holder before it forks and waits with them in place, so `inner 2>&3` would let dash's report through.
  const hold = (inner: string) => `trap : INT QUIT; exec 3>&2 2>/dev/null; (exec 2>&3 3>&-; exec ${inner}); __evoloop_s=$?; printf '\\033]777;evoloop-shell;${nonce};%d\\007' "$__evoloop_s"; exec /bin/sleep 86400`;
  if (command === null) return { file: "/bin/sh", args: ["-c", hold(`${quoted(owner)} -l -i`)], extraEnv: {} };
  const driver = POSIX_SHELLS.has(basename(owner)) ? owner : "/bin/zsh";
  const script = `trap : INT QUIT; (trap - INT QUIT; eval "$EVOLOOP_RUN"); __evoloop_e=$?; unset EVOLOOP_RUN; printf '\\n退出码 %d\\n\\033]777;evoloop-exit;${nonce};%d\\007' "$__evoloop_e" "$__evoloop_e"; exec ${JSON.stringify(owner)} -l -i`;
  return { file: "/bin/sh", args: ["-c", hold(`${quoted(driver)} -l -c ${quoted(script)}`)], extraEnv: { EVOLOOP_RUN: command } };
}

/** The shell's own exit (under the holding `sh`), with its code, when the marker with this terminal's nonce is there. */
export function shellEndMarker(output: string, nonce: string): number | null {
  const found = new RegExp(`\\u001b\\]777;evoloop-shell;${nonce};(\\d{1,3})\\u0007`).exec(output);
  return found ? Number(found[1]) : null;
}

/** A re-run's exit code in a terminal's output, when the marker with this terminal's nonce is there. */
export function exitMarker(output: string, nonce: string): number | null {
  const found = new RegExp(`\\u001b\\]777;evoloop-exit;${nonce};(\\d{1,3})\\u0007`).exec(output);
  return found ? Number(found[1]) : null;
}
