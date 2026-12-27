import type { AppliedResult, Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { LeaderNoticePacketCommand } from "@evoloop/contracts/leader-notice-packets";

type Effect = { kind: string; entityId: string; version: number };

/**
 * Leader notice packets (DEC-045 W1). The pump's steps (build, sent, observe) and the Leader's per-item decision are ordinary commands,
 * so each is journalled, replays safely and carries its own version check. All need review authority (checked by the caller).
 */
export async function applyLeaderNoticePacket(tx: Transaction, principal: Principal, command: LeaderNoticePacketCommand, now: string):
  Promise<{ result: AppliedResult; effects: Effect[] }> {
  const store = tx.leaderNoticePackets ?? (() => { throw new DomainError("CAPABILITY_UNAVAILABLE", "Leader notice packet storage is unavailable"); })();
  const ok = (entityId: string, version: number): { result: AppliedResult; effects: Effect[] } =>
    ({ result: { status: "applied", operationId: command.operationId, entityId, version }, effects: [{ kind: command.type, entityId, version }] });
  switch (command.type) {
    case "leader.noticePacket.build": {
      const session = await tx.getRuntimeSession(command.sessionId);
      if (!session || session.state !== "ready") throw new DomainError("SESSION_NOT_READY", "The Leader Session is not ready");
      const packet = await store.buildLeaderNoticePacket({ packetId: command.packetId, sessionId: command.sessionId, messageId: command.messageId,
        operationId: command.messageOperationId, content: command.content, noticeIds: command.noticeIds, withdraw: command.withdraw,
        debounceSeconds: command.debounceSeconds, recipient: command.recipient, squad: command.squad, at: now });
      return ok(packet.id, 1);
    }
    case "leader.noticePacket.sent": return ok((await store.markLeaderNoticePacketSent(command.packetId, now)).id, 1);
    case "leader.noticePacket.observe": {
      const packet = await store.observeLeaderNoticePacket({ packetId: command.packetId, outcome: command.outcome, turnId: command.turnId ?? null,
        turnStarted: command.turnStarted === true, gateBlocked: command.gateBlocked === true, evidence: command.evidence ?? null, at: now });
      return ok(packet.id, 1);
    }
    case "leader.notice.handle": {
      const item = await store.handleLeaderNoticeItem({ noticeId: command.noticeId, packetId: command.packetId ?? null, expectedVersion: command.expectedVersion, disposition: command.disposition,
        reason: command.reason, notBefore: command.notBefore ?? null, actorId: principal.actorId, operationId: command.operationId, at: now });
      return ok(item.noticeId, item.version);
    }
    // Two writes in one go: the leader's own item is settled with these words, and the coordinator gets a notice about it that reads them there.
    case "leader.notice.raise": {
      const packet = await store.getLeaderNoticePacket(command.packetId);
      if (!packet?.squad) throw new DomainError("NOT_A_SQUAD_PACKET", "这一包不是作为组长收到的，没有上一级可交。直接处理它。");
      const item = await store.handleLeaderNoticeItem({ noticeId: command.noticeId, packetId: command.packetId, expectedVersion: command.expectedVersion, disposition: "handled",
        reason: command.reason, notBefore: null, actorId: principal.actorId, operationId: command.operationId, at: now });
      const told = await store.raiseLeaderNotice({ noticeId: command.noticeId, squad: packet.squad, why: "raised", actorId: principal.actorId, sessionId: packet.sessionId });
      const applied = ok(item.noticeId, item.version);
      return told ? applied : { ...applied, result: { ...applied.result, notices: ["这一条已经写给统筹了，不再写第二条。还没发出去的，会带上你这句话；已经发出去的不再发一遍，要统筹马上知道，直接跟他说。"] } as AppliedResult };
    }
    case "leader.noticePacket.recover":
      return ok((await store.recoverLeaderNoticePacket({ packetId: command.packetId, reason: command.reason, actorId: principal.actorId, at: now })).id, 1);
  }
}
