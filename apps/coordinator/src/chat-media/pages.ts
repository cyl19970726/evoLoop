import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeConnectionsPromptly } from "../prompt-close.js";
import Fastify, { type FastifyInstance } from "fastify";
import { hasDecisionAuthority, hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { PAGE_LIMITS, pageHeaders, pageProblems, publishPageCommand, withTheme, type PublishedPageLink, type PublishedPageReceipt, type PublishedPageRef } from "@evoloop/contracts/published-pages";
import type { PageRow, PgPublishedPages } from "@evoloop/adapter-postgres/chat-media";

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export class PublishedPagesService {
  constructor(private readonly deps: { store: PgPublishedPages; canWrite: () => boolean; pagesBaseUrl?: string | null; originConfigured?: boolean; now?: () => number }) {}
  private now() { return this.deps.now?.() ?? Date.now(); }
  private tail: Promise<void> = Promise.resolve();
  /** The cap check and the insert are one step, so simultaneous publishes cannot all pass a check that only some fit. */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const before = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await before;
    try { return await fn(); } finally { release(); }
  }
  private url(path: string): string | null { return this.deps.pagesBaseUrl ? `${this.deps.pagesBaseUrl.replace(/\/$/, "")}${path}` : null; }
  private requireSession(principal: Principal, projectId: string, sessionId: string) {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "这个 Session 的页面需要它的 Session 权限");
  }
  async publish(principal: Principal, projectId: string, sessionId: string, body: unknown): Promise<PublishedPageReceipt & { url: string | null }> {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "发布页面需要这个 Session 的 Session 权限");
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "当前实例不是写入方，不能发布");
    if (this.deps.originConfigured === false) throw new DomainError("PAGES_UNAVAILABLE", "这个实例没有配置页面来源（EVOLOOP_PAGES_PORT），不能发布页面");
    const cmd = publishPageCommand.parse(body);
    const problems = pageProblems(cmd.html);
    if (problems.length) throw new DomainError("PAGE_REFUSED", `页面不能发布：${problems.join("；")}`);
    const size = Buffer.byteLength(cmd.html);
    return this.exclusive(() => this.store(principal, projectId, sessionId, cmd, size));
  }
  private async store(principal: Principal, projectId: string, sessionId: string, cmd: ReturnType<typeof publishPageCommand.parse>, size: number): Promise<PublishedPageReceipt & { url: string | null }> {
    const use = await this.deps.store.usage(projectId, sessionId);
    if (use.sessionCount >= PAGE_LIMITS.perSession)
      throw new DomainError("PAGE_QUOTA", `这个 Session 已有 ${use.sessionCount} 个有效页面（上限 ${PAGE_LIMITS.perSession}），先撤回不用的再发布`);
    if (use.sessionBytes + size > PAGE_LIMITS.sessionBytes)
      throw new DomainError("PAGE_QUOTA", `这个 Session 的有效页面已占 ${use.sessionBytes} 字节，再加这个超过 ${PAGE_LIMITS.sessionBytes} 字节上限，先撤回不用的再发布`);
    if (use.totalBytes + size > PAGE_LIMITS.totalBytes)
      throw new DomainError("PAGE_QUOTA", "整个实例的有效页面已达上限，先撤回不用的再发布");
    const token = randomBytes(24).toString("base64url");
    const days = cmd.expiresInDays ?? PAGE_LIMITS.defaultDays;
    const row = await this.deps.store.insert({ projectId, id: randomUUID(), sessionId, title: cmd.title, height: Math.min(cmd.height, PAGE_LIMITS.maxHeight),
      html: cmd.html, byteSize: size, tokenHash: hashOf(token), actorId: principal.actorId, turnId: null,
      expiresAt: new Date(this.now() + days * 24 * 3600 * 1000).toISOString() });
    const path = `/p/${token}`;
    return { id: row.id, title: row.title, height: row.height, createdAt: row.createdAt, state: "available", expiresAt: row.expiresAt, token, path, url: this.url(path) };
  }
  /** A short link to open one page, for a reader who may read this Session. The workbench asks for one each time it shows the page. */
  async readerLink(principal: Principal, projectId: string, sessionId: string, pageId: string): Promise<PublishedPageLink> {
    this.requireSession(principal, projectId, sessionId);
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "当前实例不是写入方，不能生成页面链接");
    if (this.deps.originConfigured === false) throw new DomainError("PAGES_UNAVAILABLE", "这个实例没有配置页面来源（EVOLOOP_PAGES_PORT）");
    const page = await this.deps.store.get(projectId, sessionId, pageId);
    if (!page) throw new DomainError("NOT_FOUND", "这个页面不存在，或不属于这个 Session");
    if (page.state !== "available") throw new DomainError("PAGE_GONE", page.state === "withdrawn" ? "这个页面已撤回" : "这个页面已过期");
    const token = randomBytes(24).toString("base64url");
    const expiresAt = new Date(Math.min(this.now() + PAGE_LIMITS.readerLinkMinutes * 60_000, Date.parse(page.expiresAt))).toISOString();
    await this.deps.store.addReaderLink(projectId, pageId, hashOf(token), expiresAt);
    const path = `/p/${token}`;
    return { pageId, path, url: this.url(path), expiresAt };
  }
  /** Withdraws a page: the author or anyone with decision authority on Sessions. Its content and links go at once. */
  async withdraw(principal: Principal, projectId: string, sessionId: string, pageId: string): Promise<{ withdrawn: boolean }> {
    this.requireSession(principal, projectId, sessionId);
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "当前实例不是写入方，不能撤回页面");
    const page = await this.deps.store.get(projectId, sessionId, pageId);
    if (!page) throw new DomainError("NOT_FOUND", "这个页面不存在，或不属于这个 Session");
    if (page.actorId !== principal.actorId && !hasDecisionAuthority(principal, projectId, "session"))
      throw new DomainError("FORBIDDEN", "只有发布者或有 Session 决定权的身份能撤回页面");
    return { withdrawn: await this.deps.store.revoke(projectId, sessionId, pageId, principal.actorId) };
  }
  async sweep(): Promise<number> { return this.deps.store.sweep(); }
  async forSession(projectId: string, sessionId: string): Promise<PageRow[]> { return this.deps.store.list(projectId, sessionId, 50); }
  async render(token: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
    const row = await this.deps.store.byTokenHash(hashOf(token));
    return row ? withTheme(row.html) : null;
  }
}
export const toRef = (p: PageRow): PublishedPageRef => ({ id: p.id, title: p.title, height: p.height, createdAt: p.createdAt, state: p.state, expiresAt: p.expiresAt });

/**
 * The page origin: a separate listener (so a different origin from the workbench) with exactly one route and no login. Access is the
 * unguessable token; the page itself runs in a sandbox with no network.
 */
export function buildPagesServer(service: PublishedPagesService, frameAncestors = "*"): FastifyInstance {
  const app = Fastify({ logger: false, disableRequestLogging: true });
  closeConnectionsPromptly(app);
  app.get("/p/:token", async (request, reply) => {
    const { token } = request.params as { token: string };
    const html = await service.render(token);
    if (!html) return reply.code(404).header("cache-control", "no-store").type("text/plain").send("Not found");
    return reply.code(200).headers(pageHeaders(frameAncestors)).send(html);
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).header("cache-control", "no-store").type("text/plain").send("Not found"));
  return app;
}
