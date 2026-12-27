// What the parts of the service are handed by main.ts, under the names main.ts gives them. A part names the few it needs: `Pick<Shared, "pool" | "clock">`.
import type { WorkflowService } from "@evoloop/core";
import type { AuthConfig } from "@evoloop/contracts";
import type { PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import type { Pool } from "pg";
import type { loadIntegrations } from "../configuration.js";
import type { DirectInputService } from "../direct-input/service.js";
import type { CoordinatorLease } from "../lease.js";
import type { EngineTroubles } from "../runtime/engine-troubles.js";
import type { RuntimeRunner } from "../runtime/runner.js";
import type { createScene } from "../scene/compose.js";
import type { buildServer } from "../server.js";
import type { createCommunicationAuthority } from "../session-messages/communication.js";
import type { SessionMessagePump } from "../session-messages/pump.js";
import type { postAttentionMessage } from "../session-attention/pump.js";
import type { SessionMessageService } from "@evoloop/core/session-messages";

export type Settings = Awaited<ReturnType<typeof loadIntegrations>>;
/** What the web server takes. A part returns its own few of them. */
export type ServerOptions = Parameters<typeof buildServer>[0];

export interface Shared {
  pool: Pool;
  uow: PostgresUnitOfWork;
  /** Whether this service may write now. */
  lease: CoordinatorLease;
  /** The database has migrations this code does not know: it only reads. */
  databaseIsNewer: boolean;
  clock: { now(): string };
  ids: { next(): string };
  service: WorkflowService;
  messageService: SessionMessageService;
  /** null: no AI runtime here. None is configured, it is switched off, or its section was wrong when the service started. */
  runner: RuntimeRunner | null;
  /** null without an AI runtime, like the runner. */
  messagePump: SessionMessagePump | null;
  directInput: DirectInputService | undefined;
  engineTroubles: EngineTroubles;
  scene: ReturnType<typeof createScene>;
  /** Who may say something in which Session. */
  communication: ReturnType<typeof createCommunicationAuthority>;
  /** The private configuration as it was when the service started, without the sections that were wrong then. */
  integrations: Settings;
  /** The identity file as it was when the service started; `currentIdentity` reads it again. */
  credentials: AuthConfig;
  currentIdentity: () => Promise<AuthConfig>;
  /** The project's owner as configured; null where none is. */
  configuredOwner: (projectId: string) => Promise<string | null>;
  /** Says something in a Session, as the project's configured notice sender. */
  postReminder: (projectId: string, sessionId: string, content: string, messageId: string, operationId: string) => ReturnType<typeof postAttentionMessage>;
  /** The Session the Leader's notices of a project go to, and whether it can take one now. */
  leaderNoticeSession: {
    target: (projectId: string) => Promise<NonNullable<Settings["leaderResultNotices"]>["targets"][number] | undefined>;
    ready: (projectId: string, sessionId: string) => Promise<boolean>;
  };
  /** Which identity signs for a Session; null where none is configured. */
  sessionLineBusinessActor: (projectId: string, sessionId: string) => Promise<string | null>;
}
