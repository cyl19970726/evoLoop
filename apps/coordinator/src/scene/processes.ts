import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SceneRunning, SceneService } from "@evoloop/contracts/scene";

const lsof = ["/usr/sbin/lsof", "/usr/bin/lsof"].find(path => existsSync(path));
// In the C locale they write a name in another script as \xe5…, which matches no path. Only the characters: dates stay as `known` reads them.
const utf8 = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
const run = (file: string, args: string[]) => new Promise<string>((resolve, reject) => {
  execFile(file, args, { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, env: { LC_CTYPE: utf8, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } }, (error, out) => {
    // lsof and ps end with 1 when there is nothing, or when one of the asked processes is gone.
    if (error && (error as { code?: unknown }).code !== 1) reject(error); else resolve(out);
  });
});
/** `-F pn`: a process, then what belongs to it. */
function blocks(text: string): Map<number, string[]> {
  const out = new Map<number, string[]>(); let names: string[] = [];
  for (const line of text.split("\n")) { if (line[0] === "p") { names = out.get(Number(line.slice(1))) ?? []; out.set(Number(line.slice(1)), names); } else if (line[0] === "n") names.push(line.slice(1)); }
  return out;
}
interface Known { ppid: number; tty: string; since: string; args: string }
async function known(pids: number[] | "all"): Promise<Map<number, Known>> {
  const out = new Map<number, Known>();
  if (pids.length) for (const line of (await run("/bin/ps", ["-ww", ...pids === "all" ? ["-ax"] : [], "-o", "pid=,ppid=,tty=,lstart=,args=", ...pids === "all" ? [] : ["-p", pids.join(",")]])).split("\n")) {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line);
    if (found) out.set(Number(found[1]), { ppid: Number(found[2]), tty: found[3]!, since: new Date(found[4]!).toISOString(), args: found[5]! });
  }
  return out;
}
/** What it runs, without its arguments: they may carry a secret. */
export function nameOf(args: string): string {
  const words = args.split(/\s+/), program = basename(words[0] ?? "").replace(/^-/, "");
  // Program text given on the line is not a name.
  const text = words.slice(1).find(word => !word.startsWith("-") || /^-(e|p|c|pe)$|^--(eval|print)$/.test(word))?.startsWith("-");
  const script = !text && /^(node|bun|deno|python[\d.]*|ruby|tsx)$/i.test(program) ? words.slice(1).find(word => !word.startsWith("-") && word !== "run") : undefined;
  return (script ? basename(script).replace(/\.(?:[cm]?[jt]s|py|rb)$/, "") : program).slice(0, 60) || "?";
}
/** The working tree this directory belongs to: the innermost repository on the way up. */
async function belongs(cwd: string, worktree: string): Promise<boolean> {
  if (cwd !== worktree && !cwd.startsWith(`${worktree}/`)) return false;
  for (let at = cwd; at !== worktree; at = dirname(at)) if (await lstat(join(at, ".git")).then(() => true, () => false)) return false;
  return true;
}
/**
 * Ports this user's processes listen on from inside the working tree. The directory decides, not the process tree: a service that was sent to
 * the background no longer has its starter as its parent. Null: this machine has no `lsof`.
 */
export async function listServices(worktree: string, options: { terminalPids?: number[]; servicePid?: number } = {}): Promise<SceneService[] | null> {
  if (!lsof) return null;
  const uid = String(process.getuid?.() ?? 0), root = await realpath(worktree).catch(() => null);
  if (!root) return [];
  const listening = blocks(await run(lsof, ["-nP", "-w", "-a", "-u", uid, "-iTCP", "-sTCP:LISTEN", "-Fpn"]));
  if (!listening.size) return [];
  const homes = blocks(await run(lsof, ["-nP", "-w", "-a", "-p", [...listening.keys()].join(","), "-d", "cwd", "-Fpn"])), mine: number[] = [];
  for (const [pid, [cwd]] of homes) if (cwd && await belongs(cwd, root)) mine.push(pid);
  if (!mine.length) return [];
  const terminals = options.terminalPids ?? [], about = await known([...mine, ...terminals]), ttys = new Set(terminals.flatMap(pid => { const tty = about.get(pid)?.tty; return tty && !/^\?+$/.test(tty) ? [tty] : []; }));
  const self = options.servicePid ?? process.pid, out: SceneService[] = [];
  for (const pid of mine) {
    const what = about.get(pid);
    // The engine itself runs in the working tree as well; what it started is a child of it, not of this service.
    if (!what || pid === self || what.ppid === self) continue;
    for (const port of new Set(listening.get(pid)!.map(name => Number(name.slice(name.lastIndexOf(":") + 1))).filter(n => n > 0)))
      out.push({ pid, name: nameOf(what.args), port, since: what.since, by: ttys.has(what.tty) ? "terminal" : "session" });
  }
  return out.sort((a, b) => a.port - b.port || a.pid - b.pid);
}
/** Programs with a window (an editor, a terminal) are opened by the owner. Python, and Claude's command line, only come in such a package. */
const windowed = (program: string, root: string) => /\.app\/Contents\/MacOS\/[^/]+$|\/iTermServer-[^/]*$/.test(program) && !/\/(Python|claude)\.app\/Contents\/MacOS\/[^/]+$/.test(program) && !program.startsWith(`${root}/`);
async function programs(pids: number[]): Promise<Map<number, string>> {
  if (process.platform !== "darwin" || !pids.length) return new Map();
  return new Map((await run("/bin/ps", ["-ww", "-o", "pid=,comm=", "-p", pids.join(",")])).split("\n").flatMap(line => { const found = /^\s*(\d+)\s+(.*)$/.exec(line); return found ? [[Number(found[1]), found[2]!] as const] : []; }));
}
/** Where these processes are at work; one that cannot be told is left out. */
async function homes(pids: number[]): Promise<Map<number, string>> {
  if (process.platform === "linux") return new Map((await Promise.all(pids.map(async pid => [pid, await readlink(`/proc/${pid}/cwd`).catch(() => null)] as const))).filter((entry): entry is readonly [number, string] => entry[1] !== null));
  if (!lsof || !pids.length) return new Map();
  return new Map([...blocks(await run(lsof, ["-nP", "-w", "-a", "-p", pids.join(","), "-d", "cwd", "-Fpn"]))].flatMap(([pid, [cwd]]) => cwd ? [[pid, cwd] as const] : []));
}
/**
 * What the agent's commands left running in the working tree: they may go on writing after its Turn has ended, also when it was stopped. A process is one of
 * them when it began while a tool of the agent's ran, belongs to the engine or lost its parent, and it or something it started is at work in here. So the
 * engine's own helpers (begun before any tool) and what the owner started from a terminal or an editor are not, also when that program itself was opened
 * while a tool ran: then the system is its parent, as it is of a command that lost its own, and only what it is tells them apart.
 */
export async function leftRunning(worktree: string, options: { startedIn(from: number, to: number): boolean; terminalPids?: number[]; servicePid?: number }): Promise<SceneRunning[]> {
  const root = await realpath(worktree).catch(() => null);
  if (!root) return [];
  const all = await known("all"), self = options.servicePid ?? process.pid, terminals = new Set(options.terminalPids ?? []), children = new Map<number, number[]>();
  for (const [pid, { ppid }] of all) { const list = children.get(ppid); if (list) list.push(pid); else children.set(ppid, [pid]); }
  // The system gives the time in whole seconds.
  const begun = (pid: number) => { const what = all.get(pid); if (!what) return false; const at = Date.parse(what.since); return options.startedIn(at, at + 1_000); };
  /** Its parent is gone, or it hangs on this service by way of the engine. */
  const engines = (pid: number): boolean => {
    for (let at = all.get(pid)!.ppid, first = true; ; first = false) {
      if (terminals.has(at)) return false;
      if (at === self) return true;
      const up = all.get(at);
      if (at <= 1 || !up) return first;
      if (first && up.ppid <= 1 && /^(\S*\/)?systemd( |$)/.test(up.args)) return true;
      at = up.ppid;
    }
  };
  const groups: number[][] = [], starts = [...all.keys()].filter(pid => pid !== self && !terminals.has(pid) && begun(pid) && !begun(all.get(pid)!.ppid) && engines(pid));
  const orphans = await programs(starts.filter(pid => all.get(pid)!.ppid <= 1));
  for (const pid of starts) {
    if (windowed(orphans.get(pid) ?? "", root)) continue;
    const group = [pid]; for (let i = 0; i < group.length; i++) group.push(...children.get(group[i]!) ?? []);
    groups.push(group);
  }
  if (!groups.length) return [];
  const where = await homes(groups.flat()), out: SceneRunning[] = [], services = await listServices(worktree, { ...options, terminalPids: [...terminals] }) ?? [];
  for (const group of groups) {
    const here: number[] = []; for (const pid of group) { const cwd = where.get(pid); if (cwd && await belongs(cwd, root)) here.push(pid); }
    // The one that does the work, not the shells around it.
    const pid = here.find(one => !(children.get(one) ?? []).some(child => here.includes(child)));
    if (pid !== undefined) out.push({ pid, name: nameOf(all.get(pid)!.args), since: all.get(pid)!.since, port: services.find(service => group.includes(service.pid))?.port ?? null });
  }
  return out.sort((a, b) => a.pid - b.pid);
}
