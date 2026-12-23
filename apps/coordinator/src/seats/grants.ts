import type { AuthConfig } from "@evoloop/contracts";
import type { SeatGrantGap } from "@evoloop/contracts/seats";

/** The parts of the private configuration (with team.yml composed in) that name one exact Session. */
export interface SessionGrants {
  sessionMessages?: { grants: Array<{ projectId: string; sessionId: string; senderActorId: string; senderKind?: string | undefined; enabled: boolean }> } | undefined;
  directInputs?: { grants: Array<{ projectId: string; sessionId: string; senderActorId: string; canSteer: boolean; canStart: boolean }> } | undefined;
  leaderResultNotices?: { targets: Array<{ projectId: string; sessionId: string; receiverActorId: string }> } | undefined;
  /** The project's applied team.yml names channels, so grants come from it and private entries are not used. */
  fromTeam: boolean;
}

/**
 * What the previous main Session had and the next one does not. Only a list: nothing is added, someone with the right makes
 * each change.
 */
export function missingGrants(config: SessionGrants, identities: AuthConfig, projectId: string, previous: string, next: string): SeatGrantGap[] {
  const gaps: SeatGrantGap[] = [];
  const source = config.fromTeam ? "team" as const : "private" as const;
  const at = <T extends { projectId: string; sessionId: string }>(list: T[] | undefined, sessionId: string) =>
    (list ?? []).filter(value => value.projectId === projectId && value.sessionId === sessionId);
  // Read by people: who and what, never a setting name or a Session ID (those are in the fields beside it).
  const change = (actorId: string, what: string) =>
    `请实例管理员在${config.fromTeam ? "团队设置" : "实例的私有设置"}里，给接手的会话补上身份“${actorId}”的${what}授权。`;

  const messages = at(config.sessionMessages?.grants, next).filter(grant => grant.enabled);
  for (const grant of at(config.sessionMessages?.grants, previous)) if (grant.enabled &&
    !messages.some(value => value.senderActorId === grant.senderActorId && (value.senderKind ?? "local") === (grant.senderKind ?? "local")))
    gaps.push({ kind: "message", actorId: grant.senderActorId, source, fix: change(grant.senderActorId, "发消息") });

  const direct = at(config.directInputs?.grants, next);
  for (const grant of at(config.directInputs?.grants, previous)) for (const [kind, has] of [["steer", "canSteer"], ["start", "canStart"]] as const)
    if (grant[has] && !direct.some(value => value.senderActorId === grant.senderActorId && value[has]))
      gaps.push({ kind, actorId: grant.senderActorId, source, fix: change(grant.senderActorId, kind === "steer" ? "插话" : "开新一轮") });

  const targets = at(config.leaderResultNotices?.targets, next);
  for (const target of at(config.leaderResultNotices?.targets, previous)) if (!targets.length)
    gaps.push({ kind: "notices", actorId: target.receiverActorId, source, fix: change(target.receiverActorId, "接收结果通知的") });

  for (const entry of identities) if (entry.projectIds.includes(projectId) && entry.sessionIds?.includes(previous) && !entry.sessionIds.includes(next))
    gaps.push({ kind: "session-access", actorId: entry.actorId, source: "identity",
      fix: `身份“${entry.actorId}”只能进指定的会话：请实例管理员让它也能进接手的会话。` });
  // Several credentials of one identity are one gap.
  return gaps.filter((gap, index) => gaps.findIndex(other => other.kind === gap.kind && other.actorId === gap.actorId) === index);
}
