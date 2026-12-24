// The preview tunnel: a port of this machine passed through as it is (TCP, no HTTP layer, the Host header untouched), only when every process
// listening on it runs inside this Session's working directory. Looked at when the connection is asked for and again once it is made, and
// the two must agree, so a port that changes hands in between is not passed through. Never the service's own ports, its database's, or
// anything under 1024; never another Session's (another directory) or the service itself (it does not run there).
import { connect, type Socket } from "node:net";
import { realpath } from "node:fs/promises";
import { inside, portListeners, processCwd } from "./processes.js";

export interface PortDeps {
  listeners(port: number): Promise<number[]>;
  cwdOf(pid: number): Promise<string | null>;
  /** Ports never passed through: the service's own, its pages', its database's. */
  denied(): Set<number>;
}
export const realPortDeps = (denied: () => Set<number>): PortDeps => ({ listeners: port => portListeners(port), cwdOf: pid => processCwd(pid), denied });

/** Whether this port belongs to the Session: the pids listening on it, or why not. */
export async function checkPort(deps: PortDeps, cwd: string, port: number): Promise<{ pids: number[] } | { status: number; reason: string }> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { status: 403, reason: "只转 1024 到 65535 的端口" };
  if (deps.denied().has(port)) return { status: 403, reason: "这是服务自己或数据库的端口，不转" };
  let root: string;
  try { root = await realpath(cwd); } catch { return { status: 404, reason: "这个会话的工作目录不在了" }; }
  const pids = await deps.listeners(port);
  if (!pids.length) return { status: 404, reason: `本机没有进程在听 ${port} 端口` };
  for (const pid of pids) {
    const where = await deps.cwdOf(pid);
    if (!where || !inside(root, where)) return { status: 403, reason: `${port} 端口不是在这个会话的工作目录里起的，不转` };
  }
  return { pids: pids.sort((a, b) => a - b) };
}

/** Connect to the port on this machine (IPv4 first, then IPv6), then check it once more: the same processes must be listening. */
export async function openPort(deps: PortDeps, cwd: string, port: number, before: number[]): Promise<Socket | { status: number; reason: string }> {
  const socket = await new Promise<Socket | null>(resolve => {
    const v4 = connect({ host: "127.0.0.1", port });
    v4.once("connect", () => resolve(v4));
    v4.once("error", () => {
      const v6 = connect({ host: "::1", port });
      v6.once("connect", () => resolve(v6));
      v6.once("error", () => resolve(null));
    });
  });
  if (!socket) return { status: 502, reason: `连不上 ${port} 端口` };
  const again = await checkPort(deps, cwd, port);
  if ("status" in again || again.pids.join(",") !== before.join(",")) {
    socket.destroy();
    return "status" in again ? again : { status: 409, reason: `${port} 端口刚换了进程在听，不转` };
  }
  return socket;
}
