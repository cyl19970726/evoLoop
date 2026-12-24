/**
 * Ending what a stand started. A process is the stand's own when it descends from the coordinator or was noted in <stand>/pids, or when its parent is
 * gone and its directory is inside the stand. Anything else that sits in the directory (a tester's own shell, say) is named and left alone.
 * Paths are compared resolved: /tmp is /private/tmp on this machine.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

export const marker = ".evoloop-stand";
export interface Found { pid: number; command: string; why: string }
interface Row { pid: number; ppid: number; command: string; cwd: string | null }

// Without a UTF-8 locale lsof writes a path such as 开发 as \xe5\xbc\x80…, and it would compare equal to nothing.
const utf8 = { ...process.env, LC_ALL: "en_US.UTF-8" };
const output = (file: string, args: string[]): string => {
  try { return execFileSync(file, args, { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024, env: utf8 }).toString(); }
  // lsof exits 1 when some process could not be looked at; what it did print is still right.
  catch (error) { return String((error as { stdout?: Buffer }).stdout ?? ""); }
};
function processes(): Row[] {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of output("lsof", ["-a", "-u", String(process.getuid!()), "-d", "cwd", "-Fpn"]).split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) cwds.set(pid, line.slice(1));
  }
  return output("ps", ["-axww", "-o", "pid=,ppid=,command="]).split("\n").flatMap(line => {
    const [, id, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return id ? [{ pid: Number(id), ppid: Number(parent), command: command!, cwd: cwds.get(Number(id)) ?? null }] : [];
  });
}
const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
const inside = (root: string, path: string | null) => !!path && (real(path) === root || real(path).startsWith(root + sep));

/** What is the stand's own to end, and what only happens to sit in its directory. `coordinator` is its process when it still runs. */
export function survey(root: string, coordinator: number | null): { own: Found[]; others: Found[] } {
  const rows = processes(), byPid = new Map(rows.map(row => [row.pid, row]));
  const spared = new Set<number>();
  // The stand's database is stopped by test-pg, which knows how.
  for (const row of rows) if (inside(join(root, "database"), row.cwd)) spared.add(row.pid);
  const chain = new Set<number>();
  for (let pid = process.pid; pid > 1 && !chain.has(pid); pid = byPid.get(pid)?.ppid ?? 0) chain.add(pid);
  for (const pid of chain) spared.add(pid);
  const noted = existsSync(join(root, "pids")) ? readFileSync(join(root, "pids"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { pid: number; holds: string }) : [];
  const own = new Map<number, Found>();
  const take = (row: Row, why: string) => { if (!spared.has(row.pid) && !own.has(row.pid)) own.set(row.pid, { pid: row.pid, command: row.command, why }); };
  // A process id can be used again, so a noted one only counts while it is still the same program in the same place.
  for (const { pid, holds } of noted) { const row = byPid.get(pid); if (row && row.command.includes(holds) && inside(root, row.cwd)) take(row, "试场记下的"); }
  const main = coordinator === null ? undefined : byPid.get(coordinator);
  if (main && inside(root, main.cwd)) take(main, "协调服务");
  for (let grown = true; grown;) {
    grown = false;
    for (const row of rows) if (!own.has(row.pid) && !spared.has(row.pid) && own.has(row.ppid)) { take(row, "它们开出来的"); grown = true; }
  }
  for (const row of rows) if (row.ppid === 1 && inside(root, row.cwd)) take(row, "父进程已经没了，目录在试场里");
  return { own: [...own.values()], others: rows.filter(row => inside(root, row.cwd) && !own.has(row.pid) && !spared.has(row.pid)).map(row => ({ pid: row.pid, command: row.command, why: "目录在试场里，不是试场开的" })) };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Lists, writes down, then ends: asks first, and after five seconds does not ask. */
export async function end(root: string, found: Found[]): Promise<number[]> {
  const log = join(tmpdir(), "evoloop-stand-down.log");
  for (const { pid, command, why } of found) {
    const line = `结束 ${pid}（${why}）：${command.slice(0, 160)}`;
    console.log(line);
    appendFileSync(log, `${new Date().toISOString()} ${root} ${line}\n`);
  }
  const send = (signal: NodeJS.Signals) => { for (const { pid } of found) if (alive(pid)) try { process.kill(pid, signal); } catch { /* it ended meanwhile */ } };
  send("SIGTERM");
  for (let tries = 0; tries < 50 && found.some(({ pid }) => alive(pid)); tries += 1) await new Promise(done => setTimeout(done, 100));
  send("SIGKILL");
  for (let tries = 0; tries < 50 && found.some(({ pid }) => alive(pid)); tries += 1) await new Promise(done => setTimeout(done, 100));
  return found.filter(({ pid }) => alive(pid)).map(({ pid }) => pid);
}
