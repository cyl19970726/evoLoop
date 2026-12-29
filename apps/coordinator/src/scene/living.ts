import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listProcesses, SAME_START_MS, type LeftRunning } from "./processes.js";

/**
 * One process of a command of the agent's that is still there. Its number together with when it began is nobody else's: a number is given out again, but not
 * for the same moment. `owners`: it began while a terminal of the Session was at work, so it may as well be the owner's.
 */
export interface Living { pid: number; since: string; owners?: true }

/**
 * What the agent's commands left running, by itself, for as long as it lives. The steps that began it are not kept that long (`doings.ts`, `turns.ts`), and
 * a service of long ago would be nobody's when its Session ends. One small file for each Session, which is gone when nothing of it runs. What holds
 * terminals (tmux) is not kept: it is stopped with everything in it, and the longer it lives, the likelier a window in it is the owner's.
 */
export class LivingCommands {
  constructor(private readonly dir: string) {}

  /** Throws when the file cannot be read. One that makes no sense is as none: otherwise its Session could never end. */
  async of(projectId: string, sessionId: string): Promise<Living[]> {
    return parsed(await readFile(this.file(projectId, sessionId), "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return "[]"; throw error; }));
  }
  /** `found`: all that is seen at work now, by its steps or by what was kept. What was kept and is not among it stays as well while it lives: it may be elsewhere for a moment. */
  async keep(projectId: string, sessionId: string, found: Living[]): Promise<void> {
    const file = this.file(projectId, sessionId), away = (await this.of(projectId, sessionId)).filter(one => !keptOf(found, one.pid, one.since));
    const now = [...found, ...away.length ? alive(away, await listProcesses()) : []];
    if (!now.length) { await rm(file, { force: true }); return; }
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(`${file}.new`, JSON.stringify(now), { mode: 0o600 }); await rename(`${file}.new`, file);
  }
  /** Files of which nothing lives any more: their Session has no Turn that would find it out. */
  async sweep(): Promise<void> {
    const read = (name: string) => readFile(join(this.dir, name), "utf8").catch(() => null), kept = new Map<string, string | null>();
    for (const name of await readdir(this.dir).catch(() => [])) kept.set(name, await read(name));
    if (!kept.size) return;
    const all = await listProcesses();
    // One written since is of what runs now.
    for (const [name, text] of kept) if (text !== null && !alive(parsed(text), all).length && await read(name) === text) await rm(join(this.dir, name), { force: true });
  }
  private file(projectId: string, sessionId: string): string { return join(this.dir, `${projectId}.${sessionId}`); }
}

const parsed = (text: string): Living[] => { try { const kept: unknown = JSON.parse(text); return Array.isArray(kept) ? kept.filter((one): one is Living => Number.isInteger(one?.pid) && !Number.isNaN(Date.parse(one.since))) : []; } catch { return []; } };
const isThat = (one: Living, since: string) => Math.abs(Date.parse(one.since) - Date.parse(since)) < SAME_START_MS;
/** What is kept of this very process. */
export const keptOf = (kept: Living[], pid: number, since: string): Living | undefined => kept.find(one => one.pid === pid && isThat(one, since));
const alive = (kept: Living[], all: ReadonlyMap<number, { since: string; zombie: boolean }>) => kept.filter(one => { const now = all.get(one.pid); return !!now && !now.zombie && isThat(one, now.since); });
/** What to keep of these commands, each with all its processes: one of them may go on when the first is gone. */
export const livingOf = (commands: Array<LeftRunning & { theirs: boolean }>): Living[] => commands.flatMap(one =>
  one.holds ? [] : one.group.map(({ pid, since }) => ({ pid, since, ...(one.theirs ? { owners: true as const } : {}) })));
