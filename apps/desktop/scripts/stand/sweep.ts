/**
 * Ending what a stand started, and nothing else. A process is the stand's when it was written down in <stand>/pids and still has the start it had
 * then, or descends from one that does. Where it sits proves nothing: a tmux first started inside the stand's directory has no parent and every
 * window of its owner under it. Whatever else sits in the directory is named and left alone.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { noted, plain, same } from "./pids.mjs";

export const marker = ".evoloop-stand";
export interface Found { pid: number; started: string; command: string; why: string }
interface Row { pid: number; ppid: number; started: string; command: string; cwd: string | null }

// Without a UTF-8 locale lsof writes a path such as 开发 as \xe5\xbc\x80…, and it would compare equal to nothing.
const utf8 = () => ({ ...process.env, LC_ALL: "en_US.UTF-8" });
const output = (file: string, args: string[], env: NodeJS.ProcessEnv): string => {
  try { return execFileSync(file, args, { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024, env }).toString(); }
  // lsof exits 1 when some process could not be looked at; what it did print is still right.
  catch (error) { return String((error as { stdout?: Buffer }).stdout ?? ""); }
};
function processes(): Row[] {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of output("lsof", ["-a", "-u", String(process.getuid!()), "-d", "cwd", "-Fpn"], utf8()).split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) cwds.set(pid, line.slice(1));
  }
  return output("ps", ["-axww", "-o", "pid=,ppid=,lstart=,command="], plain()).split("\n").flatMap(line => {
    const [, id, parent, started, command] = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3} [ \d]\d [\d:]{8} \d{4})\s+(.*)$/.exec(line) ?? [];
    return id ? [{ pid: Number(id), ppid: Number(parent), started: started!, command: command!, cwd: cwds.get(Number(id)) ?? null }] : [];
  });
}
const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
export const inside = (root: string, path: string | null) => !!path && (real(path) === root || real(path).startsWith(root + sep));
/** The directory one process is in. */
export const directoryOf = (pid: number) => output("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], utf8()).split("\n").find(line => line.startsWith("n"))?.slice(1) ?? null;

/** What is the stand's own to end, and what only happens to sit in its directory. */
export function survey(root: string): { own: Found[]; others: Found[] } {
  const rows = processes(), byPid = new Map(rows.map(row => [row.pid, row]));
  const spared = new Set<number>(), chain = new Set<number>();
  // The stand's database is stopped by pg_ctl, which knows how.
  for (const row of rows) if (inside(join(root, "database"), row.cwd)) spared.add(row.pid);
  for (let pid = process.pid; pid > 1 && !chain.has(pid); pid = byPid.get(pid)?.ppid ?? 0) chain.add(pid);
  for (const pid of chain) spared.add(pid);
  const own = new Map<number, Found>();
  const take = (row: Row, why: string) => { if (!spared.has(row.pid) && !own.has(row.pid)) own.set(row.pid, { pid: row.pid, started: row.started, command: row.command, why }); };
  for (const { pid, started, what } of noted(root)) { const row = byPid.get(pid); if (row?.started === started) take(row, what); }
  for (let grown = true; grown;) {
    grown = false;
    for (const row of rows) if (!own.has(row.pid) && !spared.has(row.pid) && own.has(row.ppid)) { take(row, "它们开出来的"); grown = true; }
  }
  return { own: [...own.values()], others: rows.filter(row => inside(root, row.cwd) && !own.has(row.pid) && !spared.has(row.pid)).map(row => ({ pid: row.pid, started: row.started, command: row.command, why: "目录在试场里，证明不了是试场开的" })) };
}

/** Lists, writes down, then ends: asks first, and after five seconds does not ask. Before each signal it looks again whose the id is. */
export async function end(root: string, found: Found[]): Promise<number[]> {
  const log = join(tmpdir(), "evoloop-stand-down.log");
  for (const { pid, command, why } of found) {
    const line = `结束 ${pid}（${why}）：${command.slice(0, 160)}`;
    console.log(line);
    appendFileSync(log, `${new Date().toISOString()} ${root} ${line}\n`);
  }
  const left = () => found.filter(({ pid, started }) => same(pid, started));
  const send = (signal: NodeJS.Signals) => { for (const { pid } of left()) try { process.kill(pid, signal); } catch { /* it ended meanwhile */ } };
  const gone = async () => { for (let tries = 0; tries < 50 && left().length; tries += 1) await new Promise(done => setTimeout(done, 100)); };
  send("SIGTERM");
  await gone();
  send("SIGKILL");
  await gone();
  return left().map(({ pid }) => pid);
}
