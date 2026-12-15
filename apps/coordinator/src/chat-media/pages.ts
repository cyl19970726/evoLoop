import { createHash, randomBytes, randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { PAGE_LIMITS, pageHeaders, pageProblems, publishPageCommand, withTheme, type PublishedPageReceipt, type PublishedPageRef } from "@evoloop/contracts/published-pages";
import type { PageRow, PgPublishedPages } from "@evoloop/adapter-postgres/chat-media";

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export class PublishedPagesService {
  constructor(private readonly deps: { store: PgPublishedPages; canWrite: () => boolean; pagesBaseUrl?: string | null; originConfigured?: boolean }) {}
  async publish(principal: Principal, projectId: string, sessionId: string, body: unknown): Promise<PublishedPageReceipt & { url: string | null }> {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "发布页面需要这个 Session 的 Session 权限");
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "当前实例不是写入方，不能发布");
    if (this.deps.originConfigured === false) throw new DomainError("PAGES_UNAVAILABLE", "这个实例没有配置页面来源（EVOLOOP_PAGES_PORT），不能发布页面");
    const cmd = publishPageCommand.parse(body);
    const problems = pageProblems(cmd.html);
    if (problems.length) throw new DomainError("PAGE_REFUSED", `页面不能发布：${problems.join("；")}`);
    const token = randomBytes(24).toString("base64url");
    const row = await this.deps.store.insert({ projectId, id: randomUUID(), sessionId, title: cmd.title, height: Math.min(cmd.height, PAGE_LIMITS.maxHeight),
      html: cmd.html, byteSize: Buffer.byteLength(cmd.html), tokenHash: hashOf(token), actorId: principal.actorId, turnId: null });
    const path = `/p/${token}`;
    return { id: row.id, title: row.title, height: row.height, createdAt: row.createdAt, token, path,
      url: this.deps.pagesBaseUrl ? `${this.deps.pagesBaseUrl.replace(/\/$/, "")}${path}` : null };
  }
  async forSession(projectId: string, sessionId: string): Promise<PageRow[]> { return this.deps.store.list(projectId, sessionId, 50); }
  async render(token: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
    const row = await this.deps.store.byTokenHash(hashOf(token));
    return row ? withTheme(row.html) : null;
  }
}
export const toRef = (p: PageRow): PublishedPageRef => ({ id: p.id, title: p.title, height: p.height, createdAt: p.createdAt });

/**
 * The page origin: a separate listener (so a different origin from the workbench) with exactly one route and no login. Access is the
 * unguessable token; the page itself runs in a sandbox with no network.
 */
export function buildPagesServer(service: PublishedPagesService, frameAncestors = "*"): FastifyInstance {
  const app = Fastify({ logger: false, disableRequestLogging: true });
  app.get("/p/:token", async (request, reply) => {
    const { token } = request.params as { token: string };
    const html = await service.render(token);
    if (!html) return reply.code(404).header("cache-control", "no-store").type("text/plain").send("Not found");
    return reply.code(200).headers(pageHeaders(frameAncestors)).send(html);
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).header("cache-control", "no-store").type("text/plain").send("Not found"));
  return app;
}
