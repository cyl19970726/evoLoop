/**
 * What the service does by itself for the 改进任务 of a project that names somebody to write as: what to ask the user, whose turn it is, and which stand
 * still (docs/architecture/contracts.md). Read afresh at every round; who hears it, and whether they heard it already, is found by the caller.
 */
import type { ImprovementSettings, LiveUsePlan, OpenImprovement, Task } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import { chaseFrom, DAY_MS, type ChaseStage } from "./improvement-chase.js";
import { asksInNameOf, IMPROVEMENT_METHOD, improvementLacks, improvementTeam, userSaid } from "./improvement-gate.js";
import { readImprovement, whoAgrees } from "./improvement-tasks.js";
import { liveUseStore } from "./live-use.js";

export interface ImprovementChase {
  taskId: string; title: string; stage: ChaseStage; from: string;
  /** Which wait this is. Another day, another one who has it, or anything done to it since, is another wait and begins at the first step. */
  key: (string | number)[];
  /** Whoever has to move: a Session or an actor. Null: nobody has it yet. */
  first: { id: string; name: string } | null;
  installBy: string | null;
  /** It says that it is in place and waits to be checked there. */
  handedIn: string | null;
  /** The Delivery to look at, and what was agreed about looking. */
  look: { deliveryId: string; plan: LiveUsePlan; planVersion: number } | null;
}
export interface ImprovementWatch {
  sender: string; owner: string; everyMs: number;
  ask: { taskId: string; title: string; requestId: string; why: string; content: string }[];
  /** Requests for a yes that still ask what is to be asked. */
  standing: string[];
  chase: ImprovementChase[];
  turn: { taskId: string; title: string; freedAt: string } | null;
}

const latest = (...times: (string | null | undefined)[]): string => times.filter((time): time is string => !!time).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1)!;

export async function watchImprovements(reader: Reader, settings: ImprovementSettings, hash: (text: string) => string): Promise<ImprovementWatch | null> {
  const { seats, leaders, leaderNames } = await improvementTeam(reader, settings), sender = asksInNameOf(settings, leaders);
  if (!sender) return null;
  const everyMs = settings.everyMs ?? DAY_MS, liveUse = liveUseStore(reader), { open, freedAt } = await liveUse.improvements(IMPROVEMENT_METHOD);
  const members = (await reader.team?.current())?.spec?.members ?? [];
  const watch: ImprovementWatch = { sender, owner: settings.owner!, everyMs, ask: [], standing: [], chase: [], turn: null };
  const named = (id: string) => ({ id, name: members.find(member => member.actorId === id || member.sessionId === id)?.name ?? id });
  /** Who was given it: by name, by Session, or the only one of the team in the Role that owns it. */
  const holder = async (task: Task) => {
    const assignment = await reader.sessionAssignments?.getTaskSessionAssignment(task.id) ?? null;
    if (assignment && assignment.state !== "released") return named(assignment.target.kind === "owned" ? assignment.target.sessionId : assignment.recipientActorId ?? assignment.target.linkId);
    const handoff = await reader.team?.handoff(task.id) ?? null;
    if (handoff && handoff.state !== "released" && handoff.state !== "returned") return named(handoff.recipientActorId);
    const inRole = members.filter(member => member.roleId === task.owner);
    return inRole.length === 1 ? named(inRole[0]!.actorId) : null;
  };

  for (const item of open) {
    const task = await reader.getTask(item.taskId);
    if (!task) continue;
    const change = readImprovement(task.content), plan = await liveUse.getLiveUsePlan(task.id), revision = await reader.getTaskRevision(task.id, task.currentRevisionId);
    const add = (first: ImprovementChase["first"], heldSince: string, delivery: OpenImprovement["delivery"], ...since: (string | null | undefined)[]) => {
      const from = chaseFrom({ installBy: change.installBy, timeZone: settings.timeZone, heldSince, handedOver: delivery?.now === "handed_over",
        dueAt: plan?.dueAt ?? null, badAt: delivery?.bad?.createdAt ?? null }, everyMs);
      if (!from) return;
      const key = from.stage === "undo" ? [task.id, "undo", delivery!.bad!.id, first?.id ?? "-"] : from.stage === "look" ? [task.id, "look", delivery!.id, plan!.version]
        : [task.id, "install", task.currentRevisionId, delivery?.now ?? "-", delivery?.id ?? "-", first?.id ?? "-", ...since.map(value => value ?? "-")];
      watch.chase.push({ taskId: task.id, title: task.title, ...from, key, first, installBy: change.installBy, handedIn: delivery?.now === "handed_in" ? delivery.id : null,
        look: from.stage === "look" ? { deliveryId: delivery!.id, plan: { by: plan!.by, dueAt: plan!.dueAt, where: plan!.where }, planVersion: plan!.version } : null });
    };

    if (task.state === "in_progress") {
      const { delivery } = item;
      if (delivery?.now === "handed_over") { if (!delivery.concluded && plan) add(named(plan.by), delivery.createdAt, delivery); }
      else if (delivery?.bad) add(await holder(task), delivery.bad.createdAt, delivery);
      else if (delivery?.now === "handed_in") {
        const consumer = (await reader.getTaskProposal(task.id))?.consumer;
        add(consumer ? named(consumer) : null, delivery.createdAt, delivery);
      } else {
        const sentBack = delivery && (await reader.listObservations(task.id)).filter(seen => seen.deliveryId === delivery.id).at(-1);
        add(await holder(task), latest(revision?.createdAt ?? item.createdAt, delivery?.createdAt, sentBack?.createdAt), delivery);
      }
      continue;
    }

    const lacks = (await improvementLacks(reader, task, change, settings)).length > 0, entry = await reader.sessionLines?.getLiveSessionLineEntryForTask(task.id) ?? null;
    const { by, why } = whoAgrees(change, { seats, leaderNames }), byUser = !lacks && by === "user" && entry?.sourceActorId !== settings.owner;
    const answer = byUser ? await userSaid(reader, task, settings, leaders, hash) : null;
    if (answer?.said === "ask") watch.ask.push({ taskId: task.id, title: task.title, requestId: answer.requestId!, why, content: task.content });
    if (answer?.said === "open") watch.standing.push(answer.requestId!);
    // With the user, or turned down by them: nobody else has to move, and the Leader was told what they said.
    if (answer && ["ask", "open", "refused"].includes(answer.said)) continue;
    // Behind another one it is not late, whatever its day says.
    if (await liveUse.onTrial(IMPROVEMENT_METHOD, task.id, true)) continue;
    const waited = !!freedAt && Date.parse(freedAt) > Date.parse(item.createdAt);
    if (!watch.turn && !lacks && !entry && waited && answer?.said !== "unasked") watch.turn = { taskId: task.id, title: task.title, freedAt };
    add(entry ? named(entry.sessionId) : null, latest(revision?.createdAt ?? item.createdAt, freedAt, entry?.appendedAt, answer?.at), null, entry?.id, freedAt);
  }
  return watch;
}
