import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SceneRunning, SceneService } from "@evoloop/contracts/scene";

/** The programs that are asked; tests put others in their place. */
export const tools = { ps: "/bin/ps", lsof: ["/usr/sbin/lsof", "/usr/bin/lsof"].find(path => existsSync(path)) };
// In the C locale they write a name in another script as \xe5…, which matches no path. Only the characters: dates stay as `listProcesses` reads them.
const utf8 = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
const ask = (file: string, args: string[]) => new Promise<{ text: string; pid: number; code: number }>((resolve, reject) => {
  const child = execFile(file, args, { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, env: { LC_CTYPE: utf8, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } }, (error, text) => {
    // lsof and ps end with 1 when there is nothing, or when one of the asked processes is gone.
    if (error && (error as { code?: unknown }).code !== 1) reject(error); else resolve({ text, pid: child.pid ?? 0, code: error ? 1 : 0 });
  });
});
const run = async (file: string, args: string[]) => (await ask(file, args)).text;
/** `-F pn`: a process, then what belongs to it. */
function blocks(text: string): Map<number, string[]> {
  const out = new Map<number, string[]>(); let names: string[] = [];
  for (const line of text.split("\n")) { if (line[0] === "p") { names = out.get(Number(line.slice(1))) ?? []; out.set(Number(line.slice(1)), names); } else if (line[0] === "n") names.push(line.slice(1)); }
  return out;
}
/** `since` is never later than the truth, and at most `slack` milliseconds earlier. */
interface Known { ppid: number; uid: number; zombie: boolean; tty: string; since: string; slack: number; args: string }
/** What runs could not be told. That is not the same as nothing. */
export class Unclear extends Error { constructor(what: string) { super(`what runs is not known: ${what}`); this.name = "Unclear"; } }
export async function listProcesses(pids: number[] | "all" = "all"): Promise<Map<number, Known>> {
  const out = new Map<number, Known>(), every = pids === "all";
  if (!pids.length) return out;
  const { text, pid: asker, code } = await ask(tools.ps, ["-ww", ...every ? ["-ax"] : [], "-o", "pid=,ppid=,uid=,stat=,tty=,lstart=,args=", ...every ? [] : ["-p", pids.join(",")]]);
  for (const line of text.split("\n")) {
    const found = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line);
    if (found) out.set(Number(found[1]), { ppid: Number(found[2]), uid: Number(found[3]), zombie: found[4]!.startsWith("Z"), tty: found[5]!, since: new Date(found[6]!).toISOString(), slack: 1_000, args: found[7]! });
  }
  // A whole list has the one who asked and the program that answered.
  if (every && (code !== 0 || !out.has(process.pid) || !out.has(asker))) throw new Unclear(`ps ended with ${code} and ${out.size} processes`);
  // There ps counts from the second the machine was started in, and may be two seconds off. The kernel counts in hundredths.
  if (process.platform === "linux") {
    const up = await readFile("/proc/uptime", "utf8").then(line => Number(line.split(" ")[0]) * 1_000, () => NaN), started = Date.now() - up;
    await Promise.all([...out].map(async ([pid, what]) => {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""), ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]), at = started + ticks * 10 - 50;
      if (stat && Number.isFinite(at)) { what.since = new Date(at).toISOString(); what.slack = 100; } else { what.since = new Date(Date.parse(what.since) - 1_000).toISOString(); what.slack = 3_000; }
    }));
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
  const { lsof } = tools;
  if (!lsof) return null;
  const uid = String(process.getuid?.() ?? 0), root = await realpath(worktree).catch(() => null);
  if (!root) return [];
  const listening = blocks(await run(lsof, ["-nP", "-w", "-a", "-u", uid, "-iTCP", "-sTCP:LISTEN", "-Fpn"]));
  if (!listening.size) return [];
  const homes = blocks(await run(lsof, ["-nP", "-w", "-a", "-p", [...listening.keys()].join(","), "-d", "cwd", "-Fpn"])), mine: number[] = [];
  for (const [pid, [cwd]] of homes) if (cwd && await belongs(cwd, root)) mine.push(pid);
  if (!mine.length) return [];
  const terminals = options.terminalPids ?? [], about = await listProcesses([...mine, ...terminals]), ttys = new Set(terminals.flatMap(pid => { const tty = about.get(pid)?.tty; return tty && !/^\?+$/.test(tty) ? [tty] : []; }));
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
/** How much later than its process a step may be told, on a machine that is busy. */
const TOLD_LATE_MS = 1_000;
/** Programs with a window (an editor, a terminal) are opened by the owner. Python, and Claude's command line, only come in such a package. */
const windowed = (program: string, root: string) => /\.app\/Contents\/MacOS\/[^/]+$|\/iTermServer-[^/]*$/.test(program) && !/\/(Python|claude)\.app\/Contents\/MacOS\/[^/]+$/.test(program) && !program.startsWith(`${root}/`);
async function programs(pids: number[]): Promise<Map<number, string>> {
  if (process.platform !== "darwin" || !pids.length) return new Map();
  return new Map((await run(tools.ps, ["-ww", "-o", "pid=,comm=", "-p", pids.join(",")])).split("\n").flatMap(line => { const found = /^\s*(\d+)\s+(.*)$/.exec(line); return found ? [[Number(found[1]), found[2]!] as const] : []; }));
}
/** Where these processes are at work; one that cannot be told is left out. */
async function homes(pids: number[]): Promise<Map<number, string>> {
  if (process.platform === "linux") return new Map((await Promise.all(pids.map(async pid => [pid, await readlink(`/proc/${pid}/cwd`).catch(() => null)] as const))).filter((entry): entry is readonly [number, string] => entry[1] !== null));
  const { lsof } = tools;
  if (!lsof || !pids.length) return new Map();
  return new Map([...blocks(await run(lsof, ["-nP", "-w", "-a", "-p", pids.join(","), "-d", "cwd", "-Fpn"]))].flatMap(([pid, [cwd]]) => cwd ? [[pid, cwd] as const] : []));
}
/**
 * Which of these an engine talks with: what they read and what they write both end in its hands, so they are its helpers (an MCP server, for one) and serve it
 * between Turns as well. A command has nothing to read from it (Codex: `/dev/null` or a terminal), or writes to a file (Claude). `engines`: who may hold the
 * other ends, by process.
 */
async function helpers(engines: Map<number, number>, parentOf: (pid: number) => number | undefined): Promise<Set<number>> {
  const out = new Set<number>(), held = new Map<number, Set<string>>();
  if (process.platform === "linux") {
    const link = (pid: number, fd: string) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
    // Both ends of a pipe have one name there; those of a socket, which Node makes instead, do not, and nothing tells which belong together. But a child of the
    // engine's has only what the engine gave it. The engine's own three are not what it made for a helper.
    const inherited = new Map<number, string[]>();
    for (const engine of new Set(engines.values())) {
      const all = await Promise.all((await readdir(`/proc/${engine}/fd`).catch(() => [])).map(async fd => [Number(fd), await link(engine, fd)] as const));
      held.set(engine, new Set(all.flatMap(([fd, name]) => fd > 2 && name.startsWith("pipe:") ? [name] : []))); inherited.set(engine, all.flatMap(([fd, name]) => fd <= 2 ? [name] : []));
    }
    for (const [pid, engine] of engines) {
      const ends = await Promise.all([link(pid, "0"), link(pid, "1")]);
      if (ends.every(name => held.get(engine)!.has(name) || name.startsWith("socket:") && parentOf(pid) === engine && !inherited.get(engine)!.includes(name))) out.add(pid);
    }
    return out;
  }
  const { lsof } = tools;
  if (!lsof || !engines.size) return out;
  // Each end is told with its own number and that of the other end.
  const ends = new Map<number, Map<string, { own: string; other: string }>>(); let pid = 0, fd = "", own = "";
  for (const line of (await run(lsof, ["-nP", "-w", "-p", [...new Set([...engines.keys(), ...engines.values()])].join(","), "-Fpfdn"])).split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") ends.set(pid = Number(value), new Map()); else if (line[0] === "f") { fd = value; own = ""; } else if (line[0] === "d") own = value;
    else if (line[0] === "n" && own && value.startsWith("->0x")) ends.get(pid)!.set(fd, { own, other: value.slice(2) });
  }
  for (const engine of new Set(engines.values())) held.set(engine, new Set([...ends.get(engine)?.values() ?? []].map(end => end.own)));
  for (const [one, engine] of engines) { const reads = ends.get(one)?.get("0"), writes = ends.get(one)?.get("1"); if (reads && writes && held.get(engine)!.has(reads.other) && held.get(engine)!.has(writes.other)) out.add(one); }
  return out;
}
/** A command left running: what is said of it, and all its processes, each after the one that started it. The processes are not for a page. */
export interface LeftRunning extends SceneRunning { group: Array<{ pid: number; since: string }> }
/** The start of one process told twice differs by less than this. */
const SAME_START_MS = 500;
/** How long a process with others under it gets to leave when asked. It is waited for by nothing: what is under it is held. */
const OUTER_MS = 500;
/**
 * Stops these commands as a whole. Everything of them is held still first, so that no shell takes its next step when another of its
 * processes ends, whether or not it ignores or traps what it is asked with. Then from the outside in each is asked to end and, when
 * it stays, ended; the innermost, which do the work, have until `graceMs` is over. A process is signalled only while it is still the
 * one that was listed (same start).
 */
export async function stopCommands(commands: LeftRunning[], graceMs: number): Promise<void> {
  type One = LeftRunning["group"][number];
  const held = new Map<number, One>(), parents = new Map<number, number>();
  const send = (pid: number, signal: NodeJS.Signals) => { try { process.kill(pid, signal); } catch { /* gone */ } };
  const same = (what: Known | undefined, one: One) => !!what && !what.zombie && Math.abs(Date.parse(what.since) - Date.parse(one.since)) < SAME_START_MS;
  const remaining = async (list: One[]) => { const now = await listProcesses(list.map(one => one.pid)); return list.filter(one => same(now.get(one.pid), one)); };
  const end = async (list: One[], until: number) => {
    let left = await remaining(list);
    for (const one of left) { send(one.pid, "SIGTERM"); send(one.pid, "SIGCONT"); }
    while ((left = await remaining(left)).length && Date.now() < until) await new Promise(done => setTimeout(done, 40));
    for (const one of left) send(one.pid, "SIGKILL");
  };
  try {
    // What was forked while they were being held is found under what is held by then, and held as well.
    for (let found = commands.flatMap(command => command.group), round = 0; found.length && round < 20; round++) {
      const before = await listProcesses("all");
      for (const one of found) if (one.pid > 1 && one.pid !== process.pid && same(before.get(one.pid), one)) { send(one.pid, "SIGSTOP"); held.set(one.pid, one); }
      const after = await listProcesses("all");
      for (const [pid, what] of after) parents.set(pid, what.ppid);
      found = [...after].filter(([pid, what]) => held.has(what.ppid) && !held.has(pid) && !what.zombie && pid !== process.pid).map(([pid, what]) => ({ pid, since: what.since }));
    }
    const deadline = Date.now() + graceMs, over = new Set([...held.keys()].map(pid => parents.get(pid)!));
    for (const one of held.values()) if (over.has(one.pid)) await end([one], Math.min(deadline, Date.now() + OUTER_MS));
    await end([...held.values()].filter(one => !over.has(one.pid)), Math.max(deadline, Date.now() + OUTER_MS));
  } finally {
    // Nothing is ever left held, also when what runs could not be told halfway.
    for (const pid of held.keys()) send(pid, "SIGCONT");
  }
}
/**
 * What the agent's commands left running in the working tree: they may go on writing after its Turn has ended, also when it was stopped. A process is one of
 * them when it began while a tool of the agent's ran, belongs to the engine or lost its parent, and it or something it started is at work in here. So the
 * engine's own helpers, with what they started, and what the owner started from a terminal or an editor are not, also when that program itself was opened
 * while a tool ran: then the system is its parent, as it is of a command that lost its own, and only what it is tells them apart.
 * Throws when this cannot be told: a list that is not whole, or a process of which nothing says where it is at work.
 */
export async function leftRunning(worktree: string, options: { startedIn(from: number, to: number): boolean; terminalPids?: number[]; servicePid?: number }): Promise<LeftRunning[]> {
  const root = await realpath(worktree).catch(() => null);
  if (!root) return [];
  const all = await listProcesses("all"), self = options.servicePid ?? process.pid, terminals = new Set(options.terminalPids ?? []), children = new Map<number, number[]>();
  for (const [pid, { ppid }] of all) { const list = children.get(ppid); if (list) list.push(pid); else children.set(ppid, [pid]); }
  // What this service started itself is an engine or a helper of its own, never a command.
  const begun = (pid: number) => { const what = all.get(pid); if (!what || what.zombie || what.ppid === self) return false; const at = Date.parse(what.since); return options.startedIn(at, at + what.slack + TOLD_LATE_MS); };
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
  const groups: number[][] = []; let starts = [...all.keys()].filter(pid => pid !== self && !terminals.has(pid) && begun(pid) && !begun(all.get(pid)!.ppid) && engines(pid));
  /** Up to what this service started itself. */
  const above = (pid: number): number[] => { const way = [pid]; for (let at = all.get(pid)!.ppid; at > 1 && at !== self && all.has(at); at = all.get(at)!.ppid) way.push(at); return all.get(way.at(-1)!)!.ppid === self ? way : []; };
  const ways = new Map(starts.map(pid => [pid, above(pid)])), serving = await helpers(new Map([...ways.values()].flatMap(way => way.slice(0, -1).map(pid => [pid, way.at(-1)!] as const))), pid => all.get(pid)?.ppid);
  starts = starts.filter(pid => !ways.get(pid)!.some(one => serving.has(one)));
  const orphans = await programs(starts.filter(pid => all.get(pid)!.ppid <= 1));
  for (const pid of starts) {
    if (windowed(orphans.get(pid) ?? "", root)) continue;
    const group = [pid]; for (let i = 0; i < group.length; i++) group.push(...children.get(group[i]!) ?? []);
    groups.push(group);
  }
  if (!groups.length) return [];
  // This service itself is asked for as well: when not even that is told, the answer is worth nothing.
  const whereabouts = async (pids: number[]) => { const found = await homes([...pids, process.pid]); if (!found.has(process.pid)) throw new Unclear("where a process is at work is not told"); return found; };
  const members = groups.flat().filter(pid => !all.get(pid)!.zombie), where = await whereabouts(members);
  for (let missing = members.filter(pid => !where.has(pid)), times = 1; missing.length; times++) {
    // One that ended meanwhile has stopped, and one of another user can never be asked.
    const still = [...await listProcesses(missing)].filter(([, what]) => !what.zombie && what.uid === process.getuid?.()).map(([pid]) => pid);
    if (times > 3) {
      // Some programs of the system's tell nobody (on Linux those with more rights, like the one that looks after a login). One that hangs on nothing of
      // ours is no command, or it would keep the undo away for as long as it lives.
      const ours = still.filter(pid => above(pid).length); if (ours.length) throw new Unclear(`where it is at work: ${ours.map(pid => `${nameOf(all.get(pid)!.args)} (${pid}, child of ${all.get(pid)!.ppid})`).join(", ")}`);
      break;
    }
    const again = await whereabouts(still); for (const [pid, cwd] of again) if (pid !== process.pid) where.set(pid, cwd);
    missing = still.filter(pid => !again.has(pid)); if (missing.length) await new Promise(done => setTimeout(done, 40));
  }
  const out: LeftRunning[] = [], services = await listServices(worktree, { ...options, terminalPids: [...terminals] }) ?? [];
  for (const group of groups) {
    const here: number[] = []; for (const pid of group) { const cwd = where.get(pid); if (cwd && await belongs(cwd, root)) here.push(pid); }
    // The one that does the work, not the shells around it.
    const pid = here.find(one => !(children.get(one) ?? []).some(child => here.includes(child)));
    if (pid !== undefined) out.push({ pid, name: nameOf(all.get(pid)!.args), since: all.get(pid)!.since, port: services.find(service => group.includes(service.pid))?.port ?? null,
      group: group.flatMap(one => { const what = all.get(one)!; return what.zombie ? [] : [{ pid: one, since: what.since }]; }) });
  }
  return out.sort((a, b) => a.pid - b.pid);
}
