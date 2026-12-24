import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SceneService } from "@evoloop/contracts/scene";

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
async function known(pids: number[]): Promise<Map<number, Known>> {
  const out = new Map<number, Known>();
  if (pids.length) for (const line of (await run("/bin/ps", ["-ww", "-o", "pid=,ppid=,tty=,lstart=,args=", "-p", pids.join(",")])).split("\n")) {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line);
    if (found) out.set(Number(found[1]), { ppid: Number(found[2]), tty: found[3]!, since: new Date(found[4]!).toISOString(), args: found[5]! });
  }
  return out;
}
/** What it runs, without its arguments: they may carry a secret. */
export function nameOf(args: string): string {
  const words = args.split(/\s+/), program = basename(words[0] ?? "").replace(/^-/, "");
  const script = /^(node|bun|deno|python[\d.]*|ruby|tsx)$/i.test(program) ? words.slice(1).find(word => !word.startsWith("-") && word !== "run") : undefined;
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
