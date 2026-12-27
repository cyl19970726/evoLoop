// What /health says beside `status`: the loops, the disk, the last good backup, the message gateway and whether work gets done. It is open to everyone, so times and states only: no
// path, no account, no project. What cannot be read is `unknown`, never good, and none of it changes `status` or keeps the answer waiting.
import { readFile, statfs } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { minimumFreeBytes } from "@evoloop/contracts";
import type { WorkHealth } from "./work-health.js";

/**
 * `lastRunAt`: when it last came to its end, also when what it found to do failed; null: not since the start. `on` false: this service has no such loop. One that
 * goes round with nothing to do, because it is switched off, because its engine is away or because the service may not write, is `on` and looks as fresh.
 */
export interface LoopHealth { on: boolean; lastRunAt: string | null }
/** `unreachable`: whoever asked last got nothing that shows it is there. `unknown`: nobody asked it yet. */
export interface GatewayHealth { state: "ok" | "unreachable" | "unknown" | "off"; at: string | null }
export interface MoreHealth {
  loops: Record<string, LoopHealth>;
  /** `minimumBytes`: below it no release starts. null: not known. */
  disk: { freeBytes: number | null; minimumBytes: number | null };
  /** `none`: this service was not told of any backup. `unknown`: it was, and the record cannot be read. `never`: it says that none was good. */
  backup: { state: "ok" | "none" | "never" | "unknown"; lastGoodAt: string | null };
  gateway: GatewayHealth;
  work: WorkHealth;
}

/** When each loop of the service last ran. */
export class Loops {
  private readonly loops = new Map<string, LoopHealth>();
  constructor(private readonly now: () => string) {}
  /** From now on each run of `method` is noted when it ends. A loop that is not there is one this service does not run. */
  watch<K extends string>(name: string, loop: { [key in K]: () => Promise<unknown> } | null | undefined, method: K): void {
    if (this.loops.has(name)) throw new Error(`Two loops are called ${name}`);
    const health: LoopHealth = { on: !!loop, lastRunAt: null };
    this.loops.set(name, health);
    if (!loop) return;
    const run = loop[method];
    // One that is asked again while it still runs often answers at once, "busy": that is not the end of a run, and one that hangs must not look fresh.
    let running = false;
    loop[method] = (() => {
      const answer = run.call(loop);
      if (running) return answer;
      running = true;
      const ended = () => { running = false; health.lastRunAt = this.now(); };
      // Handed on, not only looked at: a failure that nobody takes must stay one that nobody took, and not go quiet here.
      return answer.then(value => { ended(); return value; }, error => { ended(); throw error; });
    }) as typeof run;
  }
  read(): Record<string, LoopHealth> { return Object.fromEntries([...this.loops].map(([name, health]) => [name, { ...health }])); }
}

/** Notes how the gateway answered whoever asked it last. Nothing is asked for this alone. */
export function watchGateway<G extends { call(method: never, params: never): Promise<{ state: string; code?: string; correlationId: string | null }> }>(gateway: G | null, now: () => string): () => GatewayHealth {
  if (!gateway) return () => ({ state: "off", at: null });
  let health: GatewayHealth = { state: "unknown", at: null };
  const call = gateway.call;
  gateway.call = (async (method: never, params: never) => {
    const outcome = await call.call(gateway, method, params);
    // It is there when it did what was asked or refused it. An id alone shows nothing: the client makes it before it connects, and gives it with "unknown" when it
    // got no answer. A refusal without one is the client's own, which cannot read its settings; `backend_unavailable` says that what stands behind it is away.
    const there = outcome.state === "ok" || outcome.state === "rejected" && outcome.correlationId !== null && outcome.code !== "backend_unavailable";
    health = { state: there ? "ok" : "unreachable", at: now() };
    return outcome;
  }) as G["call"];
  return () => ({ ...health });
}

/** `file`: what the daily backup writes after each run, of which only `last_ok` is read. */
export async function lastGoodBackup(file: string | undefined): Promise<MoreHealth["backup"]> {
  if (!file) return { state: "none", lastGoodAt: null };
  if (isAbsolute(file)) try {
    const { last_ok: at } = JSON.parse(await readFile(file, "utf8")) as { last_ok?: unknown };
    if (at === null) return { state: "never", lastGoodAt: null };
    if (typeof at === "string" && /^\d{4}-\d\d-\d\dT/.test(at) && Number.isFinite(Date.parse(at))) return { state: "ok", lastGoodAt: new Date(at).toISOString() };
  } catch { /* said as unknown */ }
  return { state: "unknown", lastGoodAt: null };
}

export function moreHealth(deps: { loops: Loops; gateway: () => GatewayHealth; work: () => WorkHealth; backupStatusFile: string | undefined; minimumFreeGib: string | undefined; waitMs?: number;
  freeBytes?: () => Promise<number>; lastGoodBackup?: () => Promise<MoreHealth["backup"]> }): () => Promise<MoreHealth> {
  /** A disk that does not answer is not waited for, and asked once however many ask: whoever asks wants `status` first of all. */
  const soon = <T>(read: () => Promise<T>, without: T): () => Promise<T> => {
    let asked: Promise<T> | null = null;
    return async () => {
      asked ??= (async () => read())().catch(() => without).finally(() => { asked = null; });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { return await Promise.race([asked, new Promise<T>(done => { timer = setTimeout(() => done(without), deps.waitMs ?? 1000); })]); }
      finally { clearTimeout(timer); }
    };
  };
  const free = soon<number | null>(deps.freeBytes ?? (async () => { const { bavail, bsize } = await statfs(process.cwd()); return bavail * bsize; }), null);
  const good = soon(deps.lastGoodBackup ?? (() => lastGoodBackup(deps.backupStatusFile)), { state: "unknown", lastGoodAt: null });
  // A setting that is wrong says so where it is used; here it is only not known.
  let minimumBytes: number | null = null;
  try { minimumBytes = minimumFreeBytes(deps.minimumFreeGib); } catch { /* not known */ }
  return async () => {
    const [freeBytes, backup] = await Promise.all([free(), good()]);
    return { loops: deps.loops.read(), disk: { freeBytes, minimumBytes }, backup, gateway: deps.gateway(), work: deps.work() };
  };
}
