// Who may use a terminal or a preview tunnel. A WebSocket upgrade does not pass Fastify's request hooks, so every check is made here, in this
// order, each refusal with its own status and sentence:
//   1 an Origin header: refused (a browser page always sends one; the desktop's main process never does), so no web page gets in, even one
//     reaching this machine through localhost or a rebound name;
//   2 a Host that is not one of this service's addresses: refused;
//   3 the token: only `Authorization: Bearer` (a browser cannot set it on a WebSocket); a Hub-signed identity is refused;
//   4 the service holds the write lease;
//   5 the project has own Sessions configured, and for a terminal, terminals turned on;
//   6 the project owner;
//   7 a Session the owner opened, open now; its working directory is the service's, never one the client gives.
// The same 5–7 are asked again every 30 seconds for every terminal, connected or not, and 3 again for every connection.
import type { IncomingHttpHeaders } from "node:http";
import { HUB_IDENTITY_HEADER, type Principal } from "@evoloop/contracts";
import { authenticate, type AuthConfig } from "../auth.js";

export type TerminalUse = "terminal" | "tunnel";
export interface OwnSessionFacts { state: string; ownerActorId: string; cwd: string }
export interface GateDeps {
  /** The identity file as it is now (read again each time). */
  identities(): Promise<AuthConfig>;
  owner(projectId: string): Promise<string | null>;
  /** The project's own-Session settings: null when it has none; `terminal` whether terminals are on. */
  settings(projectId: string): Promise<{ terminal: boolean } | null>;
  /** The Session if the owner opened it (S1), else null. */
  ownSession(projectId: string, sessionId: string): Promise<OwnSessionFacts | null>;
  /** The Host header values this service answers to (host:port, lower case). */
  hosts(): string[];
  canWrite(): boolean;
}
export type Refusal = { status: number; reason: string };
export type Allowed = { principal: Principal; cwd: string };

/** Steps 5–7: whether this identity may use a terminal (or a tunnel) on this Session now. */
export async function checkAccess(deps: Pick<GateDeps, "owner" | "settings" | "ownSession">, use: TerminalUse, projectId: string, sessionId: string, actorId: string):
  Promise<{ cwd: string } | Refusal> {
  const settings = await deps.settings(projectId);
  if (!settings) return { status: 403, reason: "这个项目没有开“自己开的会话”" };
  if (use === "terminal" && !settings.terminal) return { status: 403, reason: "终端没开：要在服务的私有配置里打开" };
  const owner = await deps.owner(projectId);
  if (!owner || owner !== actorId) return { status: 403, reason: "终端和预览只给项目所有者" };
  const session = await deps.ownSession(projectId, sessionId);
  if (!session) return { status: 404, reason: "这不是你自己开的会话" };
  if (session.ownerActorId !== actorId) return { status: 403, reason: "这个会话不是你开的" };
  if (session.state !== "open") return { status: 409, reason: "这个会话现在不是开着的" };
  return { cwd: session.cwd };
}

/** Steps 1–7 for a WebSocket upgrade. */
export async function checkUpgrade(deps: GateDeps, headers: IncomingHttpHeaders, use: TerminalUse, projectId: string, sessionId: string): Promise<Allowed | Refusal> {
  if (headers.origin !== undefined) return { status: 403, reason: "网页不能连终端和预览，只有客户端能连" };
  const host = String(headers.host ?? "").toLowerCase();
  if (!deps.hosts().includes(host)) return { status: 403, reason: "地址不对：只认这个服务自己的地址" };
  if (headers[HUB_IDENTITY_HEADER] !== undefined) return { status: 403, reason: "经 Hub 转来的身份不能用终端和预览" };
  const principal = authenticate(headers.authorization, await deps.identities());
  if (!principal) return { status: 401, reason: "需要有效的本机访问令牌" };
  if (!deps.canWrite()) return { status: 503, reason: "协调者资格不可用" };
  const access = await checkAccess(deps, use, projectId, sessionId, principal.actorId);
  return "status" in access ? access : { principal, cwd: access.cwd };
}

/** Step 3 again for a connection: its token still names the same identity. */
export async function stillSigned(deps: Pick<GateDeps, "identities">, authorization: string | undefined, actorId: string): Promise<boolean> {
  return authenticate(authorization, await deps.identities())?.actorId === actorId;
}
