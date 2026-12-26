// The preview tunnel: a port of this machine passed through as it is (TCP, no HTTP layer, the Host header untouched), only when every process
// listening on it runs inside this Session's working directory. Looked at when the connection is asked for and again once it is made, and
// the two must agree, so a port that changes hands in between is not passed through. Never the service's own ports, its database's, or
// anything under 1024; never another Session's (another directory). Never the service itself, by its pid, whatever port it listens on; and
// when the Session's directory is the one the service runs in, or holds it (a team seat may be set to work anywhere), nothing that runs in
// the service's directory: the service's helpers run there too and cannot be told from the Session's.
import { connect, type Socket } from "node:net";
import { realpath } from "node:fs/promises";
import { inside, portListeners, processCwd } from "./processes.js";

export interface PortDeps {
  /** Who listens on a port, from a look started no earlier than `since` (ms): looks are shared, so a page opening ten connections runs one. */
  listeners(port: number, since?: number): Promise<number[]>;
  cwdOf(pid: number, since?: number): Promise<string | null>;
  /** Ports never passed through: the service's own, its pages', its database's. */
  denied(): Set<number>;
  /** The service process: its pid and the directory it runs in. Absent (some tests): the two checks on it in `checkPort` are skipped. */
  service?: { pid: number; cwd: string };
}
/**
 * A look shared by everyone who asks for one at least as recent as they need: one in flight is joined, a finished one reused while it is new
 * enough. The look made once a connection is up asks for one started after it connected, so it is never answered from before.
 */
export function sharedLooks<K, V>(look: (key: K) => Promise<V>, keep = 2000): (key: K, since?: number) => Promise<V> {
  const runs = new Map<K, { startedAt: number; value: Promise<V> }>();
  return (key, since = Date.now()) => {
    const run = runs.get(key);
    if (run && run.startedAt >= since) return run.value;
    const startedAt = Date.now(), value = look(key);
    runs.set(key, { startedAt, value });
    setTimeout(() => { if (runs.get(key)?.value === value) runs.delete(key); }, keep).unref();
    return value;
  };
}
export const realPortDeps = (denied: () => Set<number>, service: { pid: number; cwd: string } = { pid: process.pid, cwd: process.cwd() }): PortDeps =>
  ({ listeners: sharedLooks((port: number) => portListeners(port)), cwdOf: sharedLooks((pid: number) => processCwd(pid)), denied, service });

/** Whether this port belongs to the Session: the pids listening on it, or why not. */
export async function checkPort(deps: PortDeps, cwd: string, port: number, since = Date.now()): Promise<{ pids: number[] } | { status: number; reason: string }> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { status: 403, reason: "只转 1024 到 65535 的端口" };
  if (deps.denied().has(port)) return { status: 403, reason: "这是服务自己或数据库的端口，不转" };
  let root: string;
  try { root = await realpath(cwd); } catch { return { status: 404, reason: "这个会话的工作目录不在了" }; }
  // The service's own directory, when the Session's is it or holds it: there, what is the service's and what is the Session's look the same.
  const serviceDir = deps.service ? await realpath(deps.service.cwd).catch(() => deps.service!.cwd) : null;
  const shared = serviceDir !== null && inside(root, serviceDir);
  const pids = await deps.listeners(port, since);
  if (!pids.length) return { status: 404, reason: `这个网页服务停了（${port} 端口）` };
  for (const pid of pids) {
    if (deps.service && pid === deps.service.pid) return { status: 403, reason: "这是服务自己的端口，不转" };
    const where = await deps.cwdOf(pid, since);
    if (!where || !inside(root, where)) return { status: 403, reason: `${port} 端口不是在这个会话的工作目录里起的，不转` };
    if (shared && inside(serviceDir, where)) return { status: 403, reason: `${port} 端口是在服务自己运行的目录里起的，分不清是不是服务的，不转` };
  }
  return { pids: pids.sort((a, b) => a - b) };
}

/** Connect to the port on this machine (IPv4 first, then IPv6), then check it once more: the same processes must be listening. */
export async function openPort(deps: PortDeps, cwd: string, port: number, before: number[]): Promise<Socket | { status: number; reason: string }> {
  let connectedAt = 0;
  // Once connected, the fallback listeners are taken off: a reset later must not open another connection over IPv6.
  const socket = await new Promise<Socket | null>(resolve => {
    const v4 = connect({ host: "127.0.0.1", port });
    const tryV6 = () => {
      const v6 = connect({ host: "::1", port });
      const failed = () => resolve(null);
      v6.once("error", failed);
      v6.once("connect", () => { v6.off("error", failed); connectedAt = Date.now(); resolve(v6); });
    };
    v4.once("error", tryV6);
    v4.once("connect", () => { v4.off("error", tryV6); connectedAt = Date.now(); resolve(v4); });
  });
  if (!socket) return { status: 502, reason: `连不上 ${port} 端口` };
  socket.on("error", () => socket.destroy());
  // Looked at again once connected, from a look started after the connection was made: shared with others, never older.
  const again = await checkPort(deps, cwd, port, connectedAt);
  if ("status" in again || again.pids.join(",") !== before.join(",")) {
    socket.destroy();
    return "status" in again ? again : { status: 409, reason: `${port} 端口刚换了进程在听，不转` };
  }
  return socket;
}
