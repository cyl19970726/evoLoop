import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { loadIntegrations } from "../configuration.js";
import type { Principal } from "@evoloop/contracts";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { SessionMessageManualStopPreflight } from "@evoloop/contracts/session-messages";
import { previewManualStop, verifyManualStop } from "../session-messages/manual-stop.js";
import { createMessageExecutionReader } from "../session-messages/execution-capability.js";
import type { ServerOptions, Shared } from "./shared.js";

/** What the web server is given to stop a message by hand and to say whether one could run. */
export const messageRoutes = ({ uow, lease, runner, manualStopWorkflow, sessionCommunicationGrant, currentProjectWriter, currentSenderWriter, currentSessionExecutionAuthority }:
  Pick<Shared, "uow" | "lease" | "runner" | "manualStopWorkflow" | "sessionCommunicationGrant" | "currentProjectWriter" | "currentSenderWriter" | "currentSessionExecutionAuthority">) => ({
  ...(runner ? {manualStop: {
    execute: (principal:Principal,command:Extract<import("@evoloop/contracts").Command,{type:"session.message.manualStop"}>) =>
      manualStopWorkflow.execute(principal,command),
    preview: (session:RuntimeSessionRecord,turnId:string) =>
      previewManualStop(runner.nativeAdapter(),session,turnId),
    verify: (command:Extract<import("@evoloop/contracts").Command,{type:"session.message.manualStop"}>,
      session:RuntimeSessionRecord,preview:import("../session-messages/manual-stop.js").ManualStopPreview,
      preflight:SessionMessageManualStopPreflight) =>
      verifyManualStop(command,session,preview,preflight,`${homedir()}/.local/share/evoloop-pilot`,lease.canWrite),
  }} : {}),
  messageExecution: createMessageExecutionReader({
    loadConfiguration: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE),
    runtimeAvailable: () => runner?.status().available === true,
    ordinaryGrant: sessionCommunicationGrant,
    isProjectWriter: currentProjectWriter,
    isSenderWriter: currentSenderWriter,
    canExecuteSession: currentSessionExecutionAuthority,
    readSession: (projectId, sessionId) => uow.read(projectId, reader => reader.getRuntimeSession(sessionId)),
    turnsUsed: (projectId, sessionId, senderActorId) => uow.read(projectId, async reader => {
      if (!reader.sessionMessages) throw new Error("Message persistence is unavailable");
      return reader.sessionMessages.countSessionMessageTurns(sessionId, senderActorId);
    }),
    cwdIsCurrent: async cwd => { try { return await realpath(cwd) === cwd; } catch { return false; } },
  }),
}) satisfies Partial<ServerOptions>;
