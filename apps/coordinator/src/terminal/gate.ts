// Who may use a terminal or a preview tunnel. A WebSocket upgrade does not pass Fastify's request hooks, so every check is made here, in this
// order, each refusal with its own status and sentence:
//   1 an Origin header: refused (a browser page always sends one; the desktop's main process never does), so no web page gets in, even one
//     reaching this machine through localhost or a rebound name;
//   2 the token: only `Authorization: Bearer` (a browser cannot set it on a WebSocket); a Hub-signed identity is refused;
//   3 the service holds the write lease;
//   4 the project has own Sessions configured, and for a terminal, terminals turned on;
//   5 the project owner;
//   6 a terminal: a Session the owner opened, open now. A preview tunnel: that, or a team seat's current main Session, not closed (the owner
//     may watch what a seat's agent serves, never type into its directory). Either way the service says which directory it is, never the
//     client: an own Session's from its record, a seat's as the scene tells where it is at work (scene/where.ts), the same its ports are
//     listed from. Which ports of it are passed through is the tunnel's to say (tunnel.ts). The files of that directory as a page
//     (scene/page-files.ts): as a terminal, an own Session only, but whether terminals are on does not matter.
// No Host check: 1 and 2 already keep every web page out, and the service is also reached through its HTTPS entry under other names.
// The same 4–6 are asked again every 30 seconds for every terminal, connected or not, and 2 again for every connection. A preview tunnel is
// also let go when the Session is no longer that seat's main Session (replaced, or moved to another seat).
import type { IncomingHttpHeaders } from "node:http";
import { HUB_IDENTITY_HEADER, type Principal } from "@evoloop/contracts";
import { authenticate, type AuthConfig } from "../auth.js";

/** `page`: the files of the working directory as a page (scene/page-files.ts). Let in as a preview is, but only to a Session the owner opened. */
export type TerminalUse = "terminal" | "tunnel" | "page";
export interface OwnSessionFacts { state: string; ownerActorId: string; cwd: string }
/** A team seat whose current main Session this is: the seat, the Session's runtime state, the directory it is at work in now. */
export interface SeatSessionFacts { seatId: string; state: string; cwd: string }
export interface GateDeps {
  /** The identity file as it is now (read again each time). */
  identities(): Promise<AuthConfig>;
  owner(projectId: string): Promise<string | null>;
  /** The project's own-Session settings: null when it has none; `terminal` whether terminals are on. */
  settings(projectId: string): Promise<{ terminal: boolean } | null>;
  /** The Session if the owner opened it (S1), else null. */
  ownSession(projectId: string, sessionId: string): Promise<OwnSessionFacts | null>;
  /** The team seat (never an own one) whose current main Session this is, else null. Absent: no seat's Session is admitted. Tunnel only. */
  seatSession?(projectId: string, sessionId: string): Promise<SeatSessionFacts | null>;
  canWrite(): boolean;
}
export type Refusal = { status: number; reason: string };
/** `seatId`: admitted as that team seat's main Session (a preview only); null: a Session the owner opened. */
export type Access = { cwd: string; seatId: string | null };
export type Allowed = { principal: Principal } & Access;
/** A seat's main Session no longer open: its runtime is closing or closed. */
const SEAT_CLOSED = new Set(["closing", "closed"]);

/** Whether a tunnel's access, asked again, is still the one it was opened under: the same seat's main Session, or still an own Session. */
export const sameAccess = (before: Access, now: Access | Refusal): boolean => !("status" in now) && now.seatId === before.seatId;

/** Steps 4–6: whether this identity may use a terminal (or a tunnel) on this Session now. */
export async function checkAccess(deps: Pick<GateDeps, "owner" | "settings" | "ownSession" | "seatSession">, use: TerminalUse, projectId: string, sessionId: string, actorId: string):
  Promise<Access | Refusal> {
  const settings = await deps.settings(projectId);
  if (!settings) return { status: 403, reason: "这个项目没有开“自己开的会话”" };
  if (use === "terminal" && !settings.terminal) return { status: 403, reason: "终端没开：要在服务的私有配置里打开" };
  const owner = await deps.owner(projectId);
  if (!owner || owner !== actorId) return { status: 403, reason: "终端和预览只给项目所有者" };
  const session = await deps.ownSession(projectId, sessionId);
  if (!session) {
    // Only the preview looks further: a team seat's Session has no terminal of the owner's.
    const seat = use === "tunnel" ? await deps.seatSession?.(projectId, sessionId) ?? null : null;
    if (!seat) return { status: 404, reason: use === "tunnel" ? "这不是你自己开的会话，也不是哪个席位现在的主会话" : "这不是你自己开的会话" };
    if (SEAT_CLOSED.has(seat.state)) return { status: 409, reason: "这个席位的主会话已经关了" };
    return { cwd: seat.cwd, seatId: seat.seatId };
  }
  if (session.ownerActorId !== actorId) return { status: 403, reason: "这个会话不是你开的" };
  if (session.state !== "open") return { status: 409, reason: "这个会话现在不是开着的" };
  return { cwd: session.cwd, seatId: null };
}

/** Steps 1–6 for a WebSocket upgrade. */
export async function checkUpgrade(deps: GateDeps, headers: IncomingHttpHeaders, use: TerminalUse, projectId: string, sessionId: string): Promise<Allowed | Refusal> {
  if (headers.origin !== undefined) return { status: 403, reason: "网页不能连终端和预览，只有客户端能连" };
  if (headers[HUB_IDENTITY_HEADER] !== undefined) return { status: 403, reason: "经 Hub 转来的身份不能用终端和预览" };
  const principal = authenticate(headers.authorization, await deps.identities());
  if (!principal) return { status: 401, reason: "需要有效的本机访问令牌" };
  if (!deps.canWrite()) return { status: 503, reason: "协调者资格不可用" };
  const access = await checkAccess(deps, use, projectId, sessionId, principal.actorId);
  return "status" in access ? access : { principal, ...access };
}

/** Step 2 again for a connection: its token still names the same identity. */
export async function stillSigned(deps: Pick<GateDeps, "identities">, authorization: string | undefined, actorId: string): Promise<boolean> {
  return authenticate(authorization, await deps.identities())?.actorId === actorId;
}
