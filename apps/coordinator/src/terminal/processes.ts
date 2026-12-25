// Finding a terminal's processes and ending them, and finding who listens on a port and where it runs. Through `ps` and `lsof`, which both
// macOS and Linux have; every call has a time limit. Start times guard against a pid the system has given to another process since.
import { execFile } from "node:child_process";
import { readFile, readlink, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative } from "node:path";

export interface ProcessFact { pid: number; ppid: number; startedAt: string; tty: string | null }
type Run = (file: string, args: string[]) => Promise<string>;
/**
 * Whether a run's output can be used: always when it succeeded; after a plain non-zero exit only when it printed something (lsof exits 1
 * when one of the processes asked about could not be read, and still lists the others). Never when it was stopped (its time limit) or its
 * output was cut (too long): half a list must not pass for the whole one.
 */
export function usable(error: (Error & { killed?: boolean; signal?: string | null; code?: unknown }) | null, stdout: string): boolean {
  if (!error) return true;
  if (error.killed || error.signal || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || typeof error.code !== "number") return false;
  return stdout.length > 0;
}
const run: Run = (file, args) => new Promise((resolve, reject) =>
  // TZ fixed: `ps` prints start times in its own zone, read here as UTC, whatever zone the service and the system each think they are in.
  // A UTF-8 locale whatever the service has: without one, lsof writes a Chinese path as \xe5… escapes, which never matches the real path
  // (the tunnel would refuse the Session's own port). The month and weekday names stay English in it.
  execFile(file, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { PATH: "/usr/sbin:/usr/bin:/bin:/sbin", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", TZ: "UTC" } },
    (error, stdout) => (usable(error as never, stdout) ? resolve(stdout) : reject(error))));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `ps -o lstart` ("Thu Dec 24 08:01:10 2026", printed in UTC: see `run`) as an ISO time. */
export function startTimeOf(day: string, month: string, date: string, time: string, year: string): string | null {
  const m = MONTHS.indexOf(month), [h, min, s] = time.split(":").map(Number);
  if (m < 0 || !day) return null;
  const at = new Date(Date.UTC(Number(year), m, Number(date), h, min, s));
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
/** Every process this user may see: pid, parent, start time, terminal device ("??" or "?" is none). */
export async function listProcesses(exec: Run = run): Promise<ProcessFact[]> {
  const out = await exec("ps", ["-axww", "-o", "pid=,ppid=,lstart=,tty="]);
  const facts: ProcessFact[] = [];
  for (const line of out.split("\n")) {
    const p = line.trim().split(/\s+/);
    if (p.length < 8) continue;
    const startedAt = startTimeOf(p[2]!, p[3]!, p[4]!, p[5]!, p[6]!);
    if (!startedAt) continue;
    facts.push({ pid: Number(p[0]), ppid: Number(p[1]), startedAt, tty: p[7] === "??" || p[7] === "?" ? null : p[7]! });
  }
  return facts;
}
/** A shell as its terminal shows it: whether its own group is in front, whether it is asleep, and what else is in its group. */
/** `others`: the rest of its group, each with a stable `id` (pid and ps's start), its start time, and how far that may be off (ms). */
export interface ShellState { front: boolean; asleep: boolean; editing: boolean | null; others: Array<{ id: string; pid: number; startedAt: string; slack: number }> }
/**
 * When a process started, as the kernel counts it on Linux (in hundredths, from the machine's start): ps's own time there counts from the
 * second the machine started and may be two seconds early. null elsewhere, or when it cannot be read.
 */
export async function kernelStart(pid: number): Promise<number | null> {
  if (process.platform !== "linux") return null;
  const up = await readFile("/proc/uptime", "utf8").then(line => Number(line.split(" ")[0]) * 1000, () => NaN);
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
  const at = Date.now() - up + ticks * 10;
  return stat && Number.isFinite(at) ? at : null;
}
/** Like `run`, but any failure (an error, a time limit, output cut short) is a failure: half a list must never read as an idle shell. */
const strict: Run = (file, args) => new Promise((resolve, reject) =>
  execFile(file, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { PATH: "/usr/sbin:/usr/bin:/bin:/sbin", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", TZ: "UTC" } },
    (error, stdout) => (error ? reject(error) : resolve(stdout))));
/**
 * A shell's state on its terminal (pid, group, the terminal's foreground group, state, start time of every process); null when it cannot be
 * told (ps failed, ran out of time, or the shell is not there). Not by any process's name: a re-run or a script runs in a shell too, under
 * the same name. What counts as idle is the manager's to say.
 */
export async function shellState(pid: number, exec: Run = strict, started: (pid: number) => Promise<number | null> = kernelStart): Promise<ShellState | null> {
  const out = await exec("ps", ["-axww", "-o", "pid=,pgid=,tpgid=,stat=,tty=,lstart="]).catch(() => null);
  if (out === null) return null;
  const rows = out.split("\n").map(line => line.trim().split(/\s+/)).filter(p => p.length >= 10);
  const shell = rows.find(p => Number(p[0]) === pid);
  if (!shell || !(Number(shell[2]) > 0)) return null;
  const group = shell[1];
  const others: ShellState["others"] = [];
  for (const p of rows) {
    if (p[1] !== group || Number(p[0]) === pid) continue;
    const shown = startTimeOf(p[5]!, p[6]!, p[7]!, p[8]!, p[9]!);
    if (!shown) return null;
    // The kernel's time where there is one (Linux: to a tenth); else ps's, in whole seconds (up to a second late on macOS).
    const kernel = await started(Number(p[0])).catch(() => null);
    const id = `${p[0]}@${shown}`;
    others.push(kernel !== null ? { id, pid: Number(p[0]), startedAt: new Date(kernel).toISOString(), slack: 200 }
      : { id, pid: Number(p[0]), startedAt: shown, slack: process.platform === "linux" ? 3000 : 1000 });
  }
  return { front: shell[2] === group, asleep: /^[SI]/.test(shell[3]!), editing: await lineEditing(shell[4]!, exec), others };
}
/**
 * Whether the terminal is in its line editor's hands (zsh's zle, bash's readline turn canonical mode off while they wait for a line): what
 * tells a shell at its prompt from one asleep in its settings, in `x=$(sleep 2)` or in `sleep 2 & wait`, which keep the terminal canonical.
 * null when it cannot be told (no device, stty failed).
 */
export async function lineEditing(tty: string, exec: Run = strict): Promise<boolean | null> {
  if (!tty || /^\?+$/.test(tty)) return null;
  const out = await exec("stty", [process.platform === "linux" ? "-F" : "-f", `/dev/${tty}`, "-a"]).catch(() => null);
  if (out === null) return null;
  const words = out.split(/\s+/);
  return words.includes("-icanon") ? true : words.includes("icanon") ? false : null;
}

/**
 * The programs' names: the executable's file name only, never its arguments or a title the program set itself (a password on its command
 * line stays out). From the executable itself: /proc on Linux, lsof's text entry on macOS.
 */
export async function executableNames(pids: number[], exec: Run = run): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  if (process.platform === "linux") {
    await Promise.all(pids.map(async pid => { const path = await readlink(`/proc/${pid}/exe`).catch(() => null); if (path) out.set(pid, basename(path.replace(/ \(deleted\)$/, ""))); }));
    return out;
  }
  const text = await exec("lsof", ["-a", "-p", pids.join(","), "-d", "txt", "-Fpn"]).catch(() => "");
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid && !out.has(pid)) out.set(pid, basename(line.slice(1)));
  }
  return out;
}

/** Same process: same pid, started within a second of the time recorded (ps shows whole seconds). */
export const sameStart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 1500;

/**
 * A terminal's processes: its shell, every descendant of it (a background job sits in a process group of its own, so a process group alone
 * misses it), and anything else on its device (a job whose own shell has exited has no other tie left). All started no earlier than the
 * shell, both by the same ps: not than the opening time, since Linux's ps may show a start up to 2 s early, which hid the owner's shell from
 * the look for good and let such a job live on. An older one on the device is a previous terminal's; an older descendant is a program a
 * debugger in the terminal holds (macOS shows the debugger as its parent), not the terminal's to end.
 */
export function terminalProcesses(all: ProcessFact[], shell: { pid: number; startedAt: string }, tty: string | null, openedAt: string): ProcessFact[] {
  const root = all.find(p => p.pid === shell.pid && sameStart(p.startedAt, shell.startedAt));
  const since = root ? Date.parse(root.startedAt) : Date.parse(openedAt) - 1500;
  const found = new Map<number, ProcessFact>();
  if (root) {
    found.set(root.pid, root);
    for (let grew = true; grew;) {
      grew = false;
      for (const p of all) if (!found.has(p.pid) && found.has(p.ppid) && Date.parse(p.startedAt) >= since) { found.set(p.pid, p); grew = true; }
    }
  }
  if (tty) for (const p of all) if (p.tty === tty && Date.parse(p.startedAt) >= since) found.set(p.pid, p);
  return [...found.values()];
}

/**
 * What a shell that has just exited left behind: processes started after its terminal opened and before it exited, that descend from it
 * or from a process already seen as its (their parent links walked up), plus those still on its device that do. A process started later on
 * a device the system gave to a new terminal window is neither, and is never taken.
 */
export function leftByExitedShell(all: ProcessFact[], shell: { pid: number; startedAt: string }, seen: Array<{ pid: number; startedAt: string }>, openedAt: string, exitedAt: number): ProcessFact[] {
  const since = Math.min(Date.parse(openedAt), Date.parse(shell.startedAt)) - 1500, until = exitedAt + 1500;
  const ours = new Map<number, string>([[shell.pid, shell.startedAt], ...seen.map(p => [p.pid, p.startedAt] as [number, string])]);
  const byPid = new Map(all.map(p => [p.pid, p]));
  const linked = (p: ProcessFact) => {
    for (let at: ProcessFact | undefined = p, steps = 0; at && steps < 64; at = byPid.get(at.ppid), steps++) {
      const known = ours.get(at.pid);
      if (known && sameStart(known, at.startedAt)) return true;
      if (at.ppid === shell.pid && !byPid.has(shell.pid)) return true;   // still names the exited shell as parent (its pid not yet reused)
    }
    return false;
  };
  return all.filter(p => Date.parse(p.startedAt) >= since && Date.parse(p.startedAt) <= until && linked(p));
}

/** How long to wait, after SIGKILL, for the processes to be gone (the signal is only sent; the system takes them down after). */
export const KILL_WAIT_MS = 2000;
/**
 * End processes: SIGHUP to each (a shell passes it to its jobs), then, after `graceMs`, SIGKILL to those still there, each checked again by
 * its start time first, so a pid reused meanwhile is never killed. Returns only once none is there any more (checked the same way), so what
 * comes next (the working directory touched, "done" told) is after them; any still there `KILL_WAIT_MS` after SIGKILL is not taken for
 * ended: the call fails, naming them. The count is how many were asked for.
 */
export async function endProcesses(targets: Array<{ pid: number; startedAt: string }>, graceMs = 3000, list: () => Promise<ProcessFact[]> = () => listProcesses(),
  signal: (pid: number, signal: NodeJS.Signals) => void = (pid, signal) => { process.kill(pid, signal); }): Promise<number> {
  const send = (pid: number, name: NodeJS.Signals) => { try { signal(pid, name); return true; } catch { return false; } };
  const alive = async () => { const now = await list(); return targets.filter(t => now.some(p => p.pid === t.pid && sameStart(p.startedAt, t.startedAt))); };
  const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
  let left = await alive();
  for (const t of left) send(t.pid, "SIGHUP");
  const until = Date.now() + graceMs;
  while (left.length && Date.now() < until) { await pause(100); left = await alive(); }
  if (!left.length) return targets.length;
  for (const t of left) send(t.pid, "SIGKILL");
  const gone = Date.now() + KILL_WAIT_MS;
  do { await pause(20); left = await alive(); } while (left.length && Date.now() < gone);
  if (left.length) throw new Error(`still there ${KILL_WAIT_MS} ms after SIGKILL: ${left.map(t => `${t.pid}@${t.startedAt}`).join(", ")}`);
  return targets.length;
}

/** The pids listening on a TCP port of this machine. */
export async function portListeners(port: number, exec: Run = run): Promise<number[]> {
  const out = await exec("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]).catch(() => "");
  return [...new Set(out.split("\n").filter(l => l.startsWith("p")).map(l => Number(l.slice(1))).filter(n => n > 0))];
}
/** Where a process runs (its working directory), as the real path; null when it cannot be read. */
export async function processCwd(pid: number, exec: Run = run): Promise<string | null> {
  const out = await exec("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]).catch(() => "");
  const line = out.split("\n").find(l => l.startsWith("n"));
  if (!line) return null;
  try { return await realpath(line.slice(1)); } catch { return null; }
}
/** Whether `path` is `root` or inside it, by path segments (no `..` way out, both already real paths). */
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
