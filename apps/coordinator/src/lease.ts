import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import type { UnitOfWork } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";

/** After a loss: these waits, and then the last of them again and again. */
const RETRY_MS = [500, 1000, 2000, 5000], MINUTE = 60_000;
interface Holder { client: PoolClient; gone: string | null; ended: boolean }

export interface CoordinatorLeaseOptions {
  log?: (line: string) => void;
  /** Another service was the writer meanwhile: what this process has in memory is no longer true, and it must end. */
  taken?: (why: string) => void;
}

/**
 * A dedicated connection owns the process lock. It is never returned alive to the pool.
 *
 * Lost, it is got back in place, on a new connection: ending the process would break off every Turn its engines are running. That is safe as
 * long as the number in coordinator_lease_epoch is still this one's, because whoever becomes the writer puts its own there before anything else.
 */
export async function acquireCoordinatorLease(pool: Pool, options: CoordinatorLeaseOptions = {}) {
  const nonce = randomUUID(), log = options.log ?? (() => undefined);
  let holder: Holder | null = null, attempt: Holder | null = null, closed = false, over = false, leaving = false, lostAt = 0, sayAt = 0;
  let retry: NodeJS.Timeout | undefined, trying: Promise<void> | null = null;
  const waiting = new Set<(can: boolean) => void>(), listeners = new Set<(can: boolean) => void>();
  const canWrite = () => holder !== null && !closed;
  const answer = (can: boolean) => { for (const done of [...waiting]) done(can); };
  const tell = (can: boolean) => { for (const listener of [...listeners]) try { listener(can); } catch { /* whoever listens does not hold up the lease */ } };

  // Listened to from its first moment: an error on it that nobody hears would end the process.
  const open = async (): Promise<Holder> => {
    const one: Holder = { client: await pool.connect(), gone: null, ended: false };
    const gone = (why: string) => { one.gone ??= why; if (holder === one) lost(why); };
    one.client.on("error", error => gone(error.message)); one.client.on("end", () => gone("连接断了"));
    return one;
  };
  /** Never returned alive to the pool: ending the connection is what gives its lock back, even after a query that failed. */
  const end = (one: Holder | null) => { if (!one || one.ended) return; one.ended = true; one.client.release(true); };
  const lock = async (one: Holder) => (await one.client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(731209842) AS acquired")).rows[0]?.acquired === true;
  const lost = (why: string) => {
    const old = holder;
    if (!old || closed) return;
    holder = null; lostAt = Date.now(); sayAt = lostAt + MINUTE;
    log(`写资格丢了（${new Date(lostAt).toISOString()}）：${why.slice(0, 200)}。现在只能看，不能写，正在拿回来。`);
    // It may be alive and only not answering. Then it still has the lock, and would keep this very service out.
    end(old);
    tell(false);
    later(0);
  };
  const later = (tries: number) => {
    if (closed || over) return;
    retry = setTimeout(() => { trying = regain(tries).finally(() => { trying = null; }); }, RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]);
    retry.unref();
  };
  const regain = async (tries: number): Promise<void> => {
    let one: Holder | null = null, why = "锁还被占着";
    try {
      one = attempt = await open();
      if (closed) return;
      const acquired = await lock(one);
      // In this order: whoever had the lock put its number there while it had it, so read under the lock it is the last one.
      const { rows } = await one.client.query<{ nonce: string }>("SELECT nonce FROM coordinator_lease_epoch WHERE singleton=true");
      if (closed) return;
      if (rows[0]?.nonce !== nonce) {
        over = true;
        const reason = rows.length ? "这期间别的服务当过写的人" : "库里没有写的人的编号了，说不准这期间有没有别的服务写过";
        log(`写资格拿不回来：${reason}。这个服务退出，重新起来再接着做。`);
        answer(false); options.taken?.(reason);
        return;
      }
      if (acquired && one.gone === null) {
        holder = one; one = null;
        log(`写资格拿回来了，断了 ${((Date.now() - lostAt) / 1000).toFixed(1)} 秒。`);
        answer(true); tell(true);
        return;
      }
      if (acquired) why = one.gone!;
    } catch (error) { why = error instanceof Error ? error.message : String(error); }
    finally { end(one); attempt = null; }
    if (Date.now() >= sayAt && !closed) {
      log(`写资格还没拿回来，已经 ${Math.floor((Date.now() - lostAt) / MINUTE)} 分钟：${why.slice(0, 200)}。还在试。`);
      sayAt = Date.now() + 10 * MINUTE;
    }
    later(tries + 1);
  };

  const first = await open();
  try {
    if (!await lock(first)) throw new Error("Another coordinator owns this database; stop it before starting another.");
    // Publish the new lease generation before serving traffic. A manual stop transaction
    // pins this row; a successor must wait for its commit before becoming available.
    await first.client.query(`INSERT INTO coordinator_lease_epoch(singleton,nonce) VALUES(true,$1)
      ON CONFLICT(singleton) DO UPDATE SET nonce=EXCLUDED.nonce,acquired_at=now()`,[nonce]);
    if (first.gone !== null) throw new Error(first.gone);
  } catch (error) { end(first); throw error; }
  holder = first;
  const timer = setInterval(() => {
    const now = holder;
    if (now) void now.client.query("SELECT 1").catch((error: Error) => { if (holder === now) lost(error.message); });
  }, 2000);
  timer.unref();
  return {
    canWrite,
    nonce,
    /** True once it can write; false when that took longer than `withinMs`, or when this service is on its way out. */
    whenWritable(withinMs?: number): Promise<boolean> {
      if (canWrite()) return Promise.resolve(true);
      if (closed || over || leaving) return Promise.resolve(false);
      return new Promise(resolve => {
        const done = (can: boolean) => { clearTimeout(late); waiting.delete(done); resolve(can); };
        const late = withinMs === undefined ? undefined : setTimeout(() => done(false), withinMs);
        waiting.add(done);
      });
    },
    /** From here on nobody is kept waiting: the service stops, and a stop that waits for a database that is away would not end. */
    leaving() { leaving = true; answer(false); },
    /** Told as soon as it can no longer write, and as soon as it can again. */
    onChange(listener: (can: boolean) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async release() {
      if (closed) return; closed = true; clearInterval(timer); clearTimeout(retry); answer(false);
      const now = holder; holder = null;
      end(now); end(attempt);
      await trying;
    },
  };
}
export type CoordinatorLease = Awaited<ReturnType<typeof acquireCoordinatorLease>>;

/** For a service that must not write as long as it runs. It leaves the lock alone, so it keeps out no service that may. */
export function neverTheWriter(): CoordinatorLease {
  return { canWrite: () => false, nonce: randomUUID(), whenWritable: async () => false, leaving: () => undefined, onChange: () => () => undefined, release: async () => undefined };
}
/** PostgreSQL refuses every write on such a connection, whatever this code forgets to ask first. */
export function readOnlyUrl(connectionString: string): string {
  let url: URL;
  // The error of URL has the whole address in it, password and all, and nobody takes it before it is printed.
  try { url = new URL(connectionString); } catch { throw new Error("数据库连接串解析不了，没法只读打开。请写成 postgres://用户:口令@主机:端口/库 这样。"); }
  url.searchParams.set("options", [url.searchParams.get("options"), "-c default_transaction_read_only=on"].filter(Boolean).join(" "));
  return url.toString();
}

/** The row share lock pins the generation through COMMIT; the next owner updates it before serving. */
export function leaseFencedUnitOfWork(uow:UnitOfWork,lease:{nonce:string;canWrite():boolean}):UnitOfWork{
  const check=()=>{if(!lease.canWrite())throw new DomainError('LEASE_LOST','Coordinator lease lost during manual stop');};
  return {
    read:(projectId,action)=>uow.read(projectId,action),
    transaction:(projectId,action)=>uow.transaction(projectId,async tx=>{
      check();
      if(!tx.assertCoordinatorLeaseEpoch)
        throw new DomainError('MANUAL_STOP_UNAVAILABLE','Coordinator lease generation fence is unavailable');
      await tx.assertCoordinatorLeaseEpoch(lease.nonce);
      check();
      const result=await action(tx);
      check();
      return result;
    }),
  };
}
