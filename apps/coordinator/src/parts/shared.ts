// What the parts of the service are handed by main.ts, under the names main.ts gives them. A part names the few it needs: `Pick<Shared, "pool" | "clock">`.
import type { WorkflowService } from "@evoloop/core";
import type { AuthConfig } from "@evoloop/contracts";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import type { Pool } from "pg";
import type { loadIntegrations } from "../configuration.js";
import type { PersonsOf } from "../auth.js";
import type { DirectInputService } from "../direct-input/service.js";
import type { CoordinatorLease } from "../lease.js";
import type { EngineTroubles } from "../runtime/engine-troubles.js";
import type { NativeObservationBridge } from "../runtime/native-observation.js";
import type { RuntimeRunner } from "../runtime/runner.js";
import type { createScene } from "../scene/compose.js";
import type { SchedulingPump } from "../scheduling/pump.js";
import type { taskMethodSource } from "../task-methods/index.js";
import type { buildServer } from "../server.js";
import type { createCommunicationAuthority } from "../session-messages/communication.js";
import type { createSenderWriter } from "../session-messages/sender-writer.js";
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
  /** null: no AI runtime here: none is configured, or it is switched off. */
  runner: RuntimeRunner | null;
  /** null without an AI runtime, like the runner. */
  messagePump: SessionMessagePump | null;
  directInput: DirectInputService | undefined;
  engineTroubles: EngineTroubles;
  nativeObservation: NativeObservationBridge;
  scheduling: SchedulingPump;
  scene: ReturnType<typeof createScene>;
  /** Who may say something in which Session. */
  communication: ReturnType<typeof createCommunicationAuthority>;
  /** The private configuration as it was when the service started, without the sections that were wrong then. */
  integrations: Settings;
  /** The same, with what was wrong said: `problems`. */
  loadedAtStart: Settings;
  /** `integrations.runtime`. */
  runtimeConfig: Settings["runtime"];
  /** `integrations.knowledge`. */
  knowledge: Settings["knowledge"];
  /** The identity file as it was when the service started; `currentIdentity` reads it again. */
  credentials: AuthConfig;
  currentIdentity: () => Promise<AuthConfig>;
  currentProjectWriter: (projectId: string, actorId: string) => Promise<boolean>;
  currentSenderWriter: ReturnType<typeof createSenderWriter>;
  /** Whether an identity is a person, by the identity file as it is now. */
  personsOf: PersonsOf;
  /** Whether the configuration, the identity file and its grant, as they are now, let this Session run. */
  currentSessionExecutionAuthority: (session: RuntimeSessionRecord) => Promise<boolean>;
  /** The grant that lets this sender speak to the Session; null without one. */
  sessionCommunicationGrant: (projectId: string, session: RuntimeSessionRecord, sender: string, origin?: "hub", receiver?: string, taskId?: string, taskRevisionId?: string) =>
    Promise<Awaited<ReturnType<ReturnType<typeof createCommunicationAuthority>["ordinaryGrant"]>> | null>;
  /** Stops a message by hand: writes only while this service holds the writer's lock. */
  manualStopWorkflow: WorkflowService;
  /** The folder of this repository: where the Roles' skills are read from. */
  skillSourceRoot: string;
  methodSource: ReturnType<typeof taskMethodSource>;
  /** The skill files a Role is configured with. */
  roleBusinessSkillPaths: (projectId: string, roleId: string) => Promise<string[]>;
  /** Says a line that would come back every round once a minute. */
  reconciliationLog: (line: string) => void;
  /** Reads the teams' and the Roles' settings again now, not at the next 5 seconds. */
  refreshTeams: () => Promise<void>;
  /** The projects with a team or a Role whose settings this version cannot read, as they were read last. */
  unreadableSettings: () => string[];
  /** The project's owner; null when the settings name none that can be. */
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
