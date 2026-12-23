// A coordinator that dies while interjecting, for agent-seats.test.ts: the real seat and direct input services over the test's
// own schema, killed with SIGKILL at the point the test names. Not a test file.
import "../../../scripts/test-database-guard.mjs";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import { WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork } from "../src/index.ts";
import { PgDirectInputs } from "../src/direct-input.ts";
import { DirectInputService } from "../../../apps/coordinator/src/direct-input/service.ts";
import { SeatService, type SeatServiceDeps } from "../../../apps/coordinator/src/seats/service.ts";

const { url, schema, projectId, roleId, sessionId, seatId, messageId, turnId, dies } = JSON.parse(process.env.EVOLOOP_SEAT_CRASH!);
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const now = () => new Date().toISOString(), die = () => process.kill(process.pid, "SIGKILL");
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], identityKind: "human" };
const identities: AuthConfig = [{ token: "t".repeat(40), actorId: "owner", projectIds: [projectId], permissions: ["session"], identityKind: "human" }];
const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") } });
const binding = { projectId, sessionId, roleId, cwd: "/tmp/seat-test", authorizationScope: "project", nativeThreadId: `thread-${sessionId}`,
  nativeSessionId: `native-${sessionId}`, owner: "evoloop-codex-app-server" as const,
  resumeProfile: { actorId: "agent", model: null, sandbox: "danger-full-access" as const, approvalPolicy: "never" as const } };
const turn = { id: turnId, status: "inProgress" as const, completedAtUtc: null };
const runtime = { isReady: () => true, registerBinding: async () => {}, qualifyConversationThread: async () => ({ available: true, reason: "", fingerprint: "a".repeat(64) }),
  // "refused": the runtime turns out not to take input, so the reservation is refused and saved before this process dies.
  capabilities: () => ({ delivery: { midTurnInput: dies !== "refused", idleTurnStart: true } }) as never, startConversationTurn: async () => turn,
  // "sending": the process dies with the reservation saved and nothing known about the send.
  steerTurn: async () => { die(); return await new Promise<never>(() => {}); },
  listTurns: async () => ({ data: [turn], nextCursor: null }), listItems: async () => ({ data: [], nextCursor: null }) };
const direct = new DirectInputService({ store: new PgDirectInputs(pool), runtime: () => runtime, canWrite: () => true, bindingFor: async () => binding,
  admission: async () => ({ binding, grant: { projectId, sessionId, senderActorId: "owner", receiverRoleId: roleId, receiverActorId: "agent",
    cwd: "/tmp/seat-test", maxTurns: 5, enabled: true, canSteer: true, canStart: true } }) });
const service = new SeatService({ uow, execute: () => { throw new Error("not reached"); }, authority: async () => null, revision: async () => "",
  directInput: {
    capability: async () => ({ available: true, mode: "steer", expectedTurnId: turnId, reasonCode: "READY_TO_STEER", observedAt: now() }),
    submit: async (...args: Parameters<typeof direct.submit>) => { const receipt = await direct.submit(...args); die(); return receipt; },
    get: direct.get.bind(direct) },
  grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false, sessionMessages: { grants: [] } }),
  identities: async () => identities, signer: async () => "agent", posted: () => {}, canWrite: () => true, now } as unknown as SeatServiceDeps);
await service.send(owner, projectId, seatId, { operationId: randomUUID(), messageId, content: `${dies} and died`, whenBusy: "interject" });
process.exit(2);
