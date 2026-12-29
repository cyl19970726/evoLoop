import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { uptime } from "node:os";
import { basename, dirname, join } from "node:path";
import { browserSkill } from "@evoloop/contracts/capabilities";
import type { SceneRunning, SceneService } from "@evoloop/contracts/scene";

/** The programs that are asked, what tells how long the machine has been up, and what sends a signal; tests put others in their place. */
export const tools = { ps: "/bin/ps", lsof: ["/usr/sbin/lsof", "/usr/bin/lsof"].find(path => existsSync(path)), uptime, kill: (pid: number, signal: NodeJS.Signals): void => { process.kill(pid, signal); } };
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
/** Options before what is run that take no value, and those whose value is the next word. */
const plain = { python: /^-[uBOsSEIvqbdx]*m?$/, other: /^(-A|--(watch|test|inspect|inspect-brk|hot|smol|bun|no-warnings|expose-gc|enable-source-maps|experimental-strip-types|experimental-transform-types|trace-warnings|preserve-symlinks|allow-(all|net|read|write|env|run)))$/ };
const valued = { python: /^-[WX]$/, other: /^(-r|-C|--(require|import|loader|experimental-loader|env-file|env-file-if-exists|conditions|tsconfig|config))$/ };
/**
 * What it runs, without its arguments: they may carry a secret. The script is only named where every option before it is known; after any other, and after
 * program text given on the line, it is the program alone.
 */
export function nameOf(args: string): string {
  const words = args.split(/\s+/), program = basename(words[0] ?? "").replace(/^-/, ""), kind = /^python/i.test(program) ? "python" : "other";
  let script: string | undefined;
  if (/^(node|bun|deno|python[\d.]*|ruby|tsx)$/i.test(program)) for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "run") continue;
    if (!word.startsWith("-")) { script = word; break; }
    // Deno alone has a `-r` without a value.
    if (valued[kind].test(word) && !(word === "-r" && /^deno$/i.test(program))) at += 1; else if (word === "-" || !plain[kind].test(word) && !/^--(?!eval|print)[\w-]+=/.test(word)) break;
  }
  return (script ? basename(script).replace(/\.(?:[cm]?[jt]s|py|rb)$/, "") : program).slice(0, 60) || "?";
}
/** The working tree this directory belongs to: the innermost repository on the way up. `nested`: a repository further in belongs to it as well. */
async function belongs(cwd: string, worktree: string, nested = false): Promise<boolean> {
  if (cwd !== worktree && !cwd.startsWith(`${worktree}/`)) return false;
  if (nested) return true;
  for (let at = cwd; at !== worktree; at = dirname(at)) if (await lstat(join(at, ".git")).then(() => true, () => false)) return false;
  return true;
}
/** What this user's processes listen on, by process. Null: this machine has no `lsof`. */
async function listening(): Promise<Map<number, number[]> | null> {
  if (!tools.lsof) return null;
  const found = blocks(await run(tools.lsof, ["-nP", "-w", "-a", "-u", String(process.getuid?.() ?? 0), "-iTCP", "-sTCP:LISTEN", "-Fpn"]));
  return new Map([...found].map(([pid, names]) => [pid, [...new Set(names.map(name => Number(name.slice(name.lastIndexOf(":") + 1))).filter(n => n > 0))]]));
}
/**
 * Ports this user's processes listen on from inside the working tree. The directory decides, not the process tree: a service that was sent to
 * the background no longer has its starter as its parent. Null: this machine has no `lsof`.
 */
export async function listServices(worktree: string, options: { terminalPids?: number[]; servicePid?: number } = {}): Promise<SceneService[] | null> {
  const { lsof } = tools;
  if (!lsof) return null;
  const root = await realpath(worktree).catch(() => null);
  if (!root) return [];
  const ports = (await listening())!;
  if (!ports.size) return [];
  const homes = blocks(await run(lsof, ["-nP", "-w", "-a", "-p", [...ports.keys()].join(","), "-d", "cwd", "-Fpn"])), mine: number[] = [];
  for (const [pid, [cwd]] of homes) if (cwd && await belongs(cwd, root)) mine.push(pid);
  if (!mine.length) return [];
  const terminals = options.terminalPids ?? [], about = await listProcesses([...mine, ...terminals]), ttys = new Set(terminals.flatMap(pid => { const tty = about.get(pid)?.tty; return tty && !/^\?+$/.test(tty) ? [tty] : []; }));
  const self = options.servicePid ?? process.pid, out: SceneService[] = [];
  for (const pid of mine) {
    const what = about.get(pid);
    // The engine itself runs in the working tree as well; what it started is a child of it, not of this service.
    if (!what || pid === self || what.ppid === self) continue;
    for (const port of ports.get(pid)!)
      out.push({ pid, name: nameOf(what.args), port, since: what.since, by: ttys.has(what.tty) ? "terminal" : "session" });
  }
  return out.sort((a, b) => a.port - b.port || a.pid - b.pid);
}
/** How much later than its process a step may be told, on a machine that is busy. */
export const TOLD_LATE_MS = 1_000;
/** Programs with a window (an editor, a terminal) are opened by the owner. Python, and Claude's command line, only come in such a package. */
const windowed = (program: string, root: string) => /\.app\/Contents\/MacOS\/[^/]+$|\/iTermServer-[^/]*$/.test(program) && !/\/(Python|claude)\.app\/Contents\/MacOS\/[^/]+$/.test(program) && !program.startsWith(`${root}/`);
const keeper = new RegExp(`^(?!-)(?:(?! -|\\.[cm]?[jt]sx? ).)*/${browserSkill}\\.mjs __watchdog `);
/**
 * What stays with a browser and writes nothing of the work: the one the browser skill leaves to close it once nobody uses it, which looks only every 30 s
 * whether it is gone, and the one it starts itself to report a crash. They end with it.
 */
const minds = (program: string, args: string, root: string) => /(^|\/)node$/.test(program) && args.startsWith(`${program} `) && keeper.test(args.slice(program.length + 1)) || /\/chrome_crashpad_handler$/.test(program) && !program.startsWith(`${root}/`);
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
 * What is no command among these, each given with the processes above it, up to what this service started itself. `engines`: one that a wrapper started and gave
 * its own input and output to (Codex installed by npm is a Node program that starts the real one) is the engine, however many such there are. `helpers`: one the
 * engine talks with, or under such a one: what it reads and what it writes both end in the engine's hands (an MCP server, for one), and it serves it between
 * Turns as well. A command has nothing to read from it (Codex: `/dev/null` or a terminal), or writes to a file (Claude).
 */
async function noCommands(ways: number[][], parentOf: (pid: number) => number | undefined): Promise<{ engines: Set<number>; helpers: Set<number> }> {
  const engines = new Set<number>(), helpers = new Set<number>(), all = new Set(ways.flat());
  if (!all.size) return { engines, helpers };
  const { same, talks } = await ends([...all], parentOf);
  for (const way of ways) {
    let engine = way.length - 1;
    while (engine > 0 && same(way[engine - 1]!, way[engine]!)) { engine -= 1; engines.add(way[engine]!); }
    if (way.slice(0, engine).some(pid => talks(pid, way[engine]!))) helpers.add(way[0]!);
  }
  return { engines, helpers };
}
/** What these processes read from and write to: whether two have the very same ends, and whether one's other ends are held by the other. */
async function ends(pids: number[], parentOf: (pid: number) => number | undefined): Promise<{ same(one: number, other: number): boolean; talks(one: number, engine: number): boolean }> {
  if (process.platform === "linux") {
    const link = (pid: number, fd: string) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
    // Both ends of a pipe have one name there; those of a socket, which Node makes instead, do not, and nothing tells which belong together. But a child of the
    // engine's has only what the engine gave it. The engine's own three are not what it made for a helper.
    const names = new Map(await Promise.all(pids.map(async pid => [pid, new Map(await Promise.all((await readdir(`/proc/${pid}/fd`).catch(() => [])).map(async fd => [Number(fd), await link(pid, fd)] as const)))] as const)));
    const two = (pid: number) => [names.get(pid)?.get(0) ?? "", names.get(pid)?.get(1) ?? ""];
    return { same: (one, other) => two(one).every((name, at) => /^(pipe|socket):/.test(name) && name === two(other)[at]),
      talks: (one, engine) => { const all = [...names.get(engine) ?? []];
        return two(one).every(name => name.startsWith("pipe:") && all.some(([fd, held]) => fd > 2 && held === name) || name.startsWith("socket:") && parentOf(one) === engine && !all.some(([fd, held]) => fd <= 2 && held === name)); } };
  }
  const { lsof } = tools;
  if (!lsof) return { same: () => false, talks: () => false };
  // Each end is told with its own number and that of the other end.
  const told = new Map<number, Map<string, { own: string; other: string }>>(); let pid = 0, fd = "", own = "";
  for (const line of (await run(lsof, ["-nP", "-w", "-p", pids.join(","), "-Fpfdn"])).split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") told.set(pid = Number(value), new Map()); else if (line[0] === "f") { fd = value; own = ""; } else if (line[0] === "d") own = value;
    else if (line[0] === "n" && own && value.startsWith("->0x")) told.get(pid)!.set(fd, { own, other: value.slice(2) });
  }
  const two = (one: number) => [told.get(one)?.get("0"), told.get(one)?.get("1")];
  return { same: (one, other) => two(one).every((end, at) => !!end && end.own === two(other)[at]?.own),
    talks: (one, engine) => { const held = new Set([...told.get(engine)?.values() ?? []].map(end => end.own)); return two(one).every(end => !!end && held.has(end.other)); } };
}
/**
 * A command left running: what is said of it, and all its processes, each after the one that started it. The processes are not for a page. `loose`: it hangs on
 * nothing any more, so who began it is only told by when. `holds`: it holds terminals of its own (tmux), which are opened to outlive the one they were opened in.
 */
export interface LeftRunning extends SceneRunning { group: Array<{ pid: number; since: string }>; loose: boolean; holds: boolean }
/** When this machine was started, by its clock as it is now: nothing from before runs any more. `NaN` when that is not told, and then nothing is from before. */
export function startedUpAt(): number { try { const up = tools.uptime(); return up > 0 ? Date.now() - up * 1_000 : NaN; } catch { return NaN; } }
type All = ReadonlyMap<number, Known>;
/** The first process, or the one of a user on Linux: they take in whoever lost a parent. */
const adopts = (all: All, pid: number): boolean => { const what = all.get(pid); return pid <= 1 || !!what && what.ppid <= 1 && /^(\S*\/)?systemd( |$)/.test(what.args); };
/** What this one hangs on, up to the first process. */
const holdsUp = (all: All, self: number): Set<number> => { const over = new Set<number>(); for (let at = all.get(self)?.ppid ?? 0; at > 0 && !over.has(at); at = all.get(at)?.ppid ?? 0) over.add(at); return over; };
/** The start of one process told twice differs by less than this. */
export const SAME_START_MS = 500;
/**
 * Stops these commands as a whole. Everything of them is held still first, so that no shell takes its next step when another of its
 * processes ends, and then everything is ended where it stands, what was started last first. Nothing is asked to leave: what a
 * process does when asked is one more step of the command, and what it begins then is found by nobody. A process is held only
 * while it is still the one that was listed (same start).
 *
 * One that has this service, anything the service hangs on, or what takes in whoever lost a parent among its processes is no command, whatever made it
 * look like one: nothing of it is touched, and it is given back.
 */
export async function stopCommands(commands: LeftRunning[]): Promise<LeftRunning[]> {
  if (!commands.length) return [];
  const now = await listProcesses("all"), over = holdsUp(now, process.pid);
  const refused = commands.filter(({ group }) => group.some(({ pid }) => pid === process.pid || over.has(pid) || adopts(now, pid)));
  type One = LeftRunning["group"][number];
  const held = new Set<number>();
  const send = (pid: number, signal: NodeJS.Signals) => { try { tools.kill(pid, signal); return true; } catch { return false; /* gone, or not ours */ } };
  const same = (what: Known | undefined, one: One) => !!what && !what.zombie && Math.abs(Date.parse(what.since) - Date.parse(one.since)) < SAME_START_MS;
  try {
    // What was forked while they were being held is found under what is held by then, and held as well.
    for (let found = commands.filter(command => !refused.includes(command)).flatMap(command => command.group), round = 0; found.length && round < 20; round++) {
      const before = await listProcesses("all");
      for (const one of found) if (one.pid > 1 && one.pid !== process.pid && same(before.get(one.pid), one) && send(one.pid, "SIGSTOP")) held.add(one.pid);
      found = [...await listProcesses("all")].filter(([pid, what]) => held.has(what.ppid) && !held.has(pid) && !what.zombie && pid !== process.pid).map(([pid, what]) => ({ pid, since: what.since }));
    }
  } finally {
    // What is held is ended, also when what runs could not be told halfway: nothing is left held, and nothing goes on. Under
    // before over, so that nothing is let go by its parent's end.
    for (const pid of [...held].reverse()) send(pid, "SIGKILL");
  }
  return refused;
}
/**
 * What the agent's commands left running in the working tree: they may go on writing after its Turn has ended, also when it was stopped. A process is one of
 * them when it began while a tool of the agent's ran, belongs to the engine or lost its parent, and it or something it started is at work in here. So the
 * engine's own helpers, with what they started, and what the owner started from a terminal or an editor are not, also when that program itself was opened
 * while a tool ran: then the system is its parent, as it is of a command that lost its own, and only what it is tells them apart.
 * With `nested` one at work in a repository further in counts as well. `known`: this very process was found to be one of them before.
 * Throws when this cannot be told: a list that is not whole, or a process of which nothing says where it is at work.
 */
export async function leftRunning(worktree: string, options: { startedIn(from: number, to: number): boolean; known?(pid: number, since: string): boolean; terminalPids?: number[]; servicePid?: number; nested?: boolean }): Promise<LeftRunning[]> {
  const root = await realpath(worktree).catch(() => null);
  if (!root) return [];
  const all = await listProcesses("all"), self = options.servicePid ?? process.pid, terminals = new Set(options.terminalPids ?? []), children = new Map<number, number[]>();
  for (const [pid, { ppid }] of all) { const list = children.get(ppid); if (list) list.push(pid); else children.set(ppid, [pid]); }
  const known = (pid: number) => !!options.known?.(pid, all.get(pid)!.since);
  // What takes in whoever lost a parent is no command, and neither is what this service itself hangs on: everything on the machine hangs on them, and when
  // that was started again in the middle of a Turn, they began in its time as well.
  const over = holdsUp(all, self);
  // What this service started itself is an engine or a helper of its own, never a command; nor is the engine such a one started for it.
  const inner = new Set<number>(), begun = (pid: number) => { const what = all.get(pid); if (!what || what.zombie || what.ppid === self || adopts(all, pid) || over.has(pid) || inner.has(pid)) return false; if (known(pid)) return true; const at = Date.parse(what.since); return options.startedIn(at, at + what.slack + TOLD_LATE_MS); };
  /** Its parent is gone, or it hangs on this service by way of the engine. */
  const engines = (pid: number): boolean => {
    for (let at = all.get(pid)!.ppid, first = true; ; first = false) {
      if (terminals.has(at)) return false;
      if (at === self) return true;
      const up = all.get(at);
      if (at <= 1 || !up) return first;
      if (first && adopts(all, at)) return true;
      at = up.ppid;
    }
  };
  const groups: number[][] = [], candidates = () => [...all.keys()].filter(pid => pid !== self && !terminals.has(pid) && begun(pid) && !begun(all.get(pid)!.ppid) && (known(pid) || engines(pid)));
  let starts = candidates();
  /** Up to what this service started itself. */
  const above = (pid: number): number[] => { const way = [pid]; for (let at = all.get(pid)!.ppid; at > 1 && at !== self && all.has(at); at = all.get(at)!.ppid) way.push(at); return all.get(way.at(-1)!)!.ppid === self ? way : []; };
  for (;;) {
    const found = await noCommands(starts.map(above).filter(way => way.length), pid => all.get(pid)?.ppid), engine = starts.filter(pid => found.engines.has(pid));
    if (!engine.length) { starts = starts.filter(pid => !found.helpers.has(pid)); break; }
    // What such an engine began is looked at in its place.
    for (const pid of engine) inner.add(pid);
    starts = candidates();
  }
  const orphans = await programs(starts.filter(pid => all.get(pid)!.ppid <= 1));
  for (const pid of starts) {
    const { ppid, args } = all.get(pid)!, program = orphans.get(pid) ?? (ppid <= 1 ? args.split(" ", 1)[0]! : "");
    if (windowed(program, root) || minds(program, args, root)) continue;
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
  // By process and not by directory: a service begun here may be at work in a repository further in.
  const out: LeftRunning[] = [], ports = await listening() ?? new Map<number, number[]>();
  for (const group of groups) {
    const here: number[] = []; for (const pid of group) { const cwd = where.get(pid); if (cwd && await belongs(cwd, root, options.nested)) here.push(pid); }
    // The one that does the work, not the shells around it.
    const pid = here.find(one => !(children.get(one) ?? []).some(child => here.includes(child)));
    if (pid !== undefined) out.push({ pid, name: nameOf(all.get(pid)!.args), since: all.get(pid)!.since, port: group.flatMap(one => ports.get(one) ?? [])[0] ?? null,
      loose: !above(group[0]!).length, holds: /^(tmux:?|screen|zellij)$/i.test(basename(all.get(group[0]!)!.args.split(/\s/)[0]!)),
      group: group.flatMap(one => { const what = all.get(one)!; return what.zombie ? [] : [{ pid: one, since: what.since }]; }) });
  }
  return out.sort((a, b) => a.pid - b.pid);
}
