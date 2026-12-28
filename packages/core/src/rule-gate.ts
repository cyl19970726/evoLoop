/**
 * The one door through which a rule kept as a document comes into force or goes out of it (docs/architecture/contracts.md, 规矩当文档存). Every command that can do
 * either asks here, and for a document that is no rule nothing changes. Who has to agree is decided where it is for 改进任务: `whoAgrees`.
 */
import type { Document, DocumentRevision } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { WorkRule, WorkRuleFacts } from "@evoloop/contracts/work-rules";
import { IMPROVEMENT_METHOD, improvementTeam, type ImprovementTeam } from "./improvement-gate.js";
import { readImprovement, whoAgrees } from "./improvement-tasks.js";
import { cannotBeRule } from "./work-rules.js";

export type RuleChange =
  | { as: "agree"; revision: DocumentRevision }
  /** Back to a version that was agreed to before, word for word. */
  | { as: "return"; revision: DocumentRevision }
  | { as: "archive" }
  /** What counted before it was taken down counts again at once: agreed to anew. */
  | { as: "restore" };

const no = (message: string) => new DomainError("RULE_NOT_AGREED", message);
/** Which 改进任务 a version belongs to stands in the first line of its reason. */
const improvementOf = (reason: string): string | null =>
  /^\s*改进任务\s*[：:]\s*([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![0-9a-z-])/i.exec(reason.split("\n", 1)[0]!)?.[1]?.toLowerCase() ?? null;

/** Who has to agree to this version: by whom it will really reach, which the configuration says, and not by what its Task says about that. */
async function agreedToBy(tx: Transaction, rule: WorkRule, revision: DocumentRevision, team: ImprovementTeam): Promise<{ by: "leader" | "user"; why: string }> {
  const user = (why: string) => ({ by: "user" as const, why });
  if (rule.asks === "user") return user("配置里写了这份归使用者点头");
  const taskId = improvementOf(revision.reason);
  if (!taskId) return user("这一版理由的第一行没写是哪件改进任务（“改进任务：编号”）");
  const task = await tx.getTask(taskId);
  if (task?.state !== "in_progress" || (await tx.getTaskRevision(task.id, task.currentRevisionId))?.method !== IMPROVEMENT_METHOD) return user("理由第一行写的那件，不是正在做的改进任务");
  return whoAgrees({ ...readImprovement(task.content), members: rule.members }, team);
}

/** The rule this document is, once whoever does it may; null: it is none. */
export async function assertRuleChange(tx: Transaction, document: Document, change: RuleChange): Promise<WorkRule | null> {
  if (!tx.workRules) return null;
  // Wrong is not off: while it cannot be read which documents are rules, that is thrown on, and the caller is told which section it is.
  const { rules, owner, improvement }: WorkRuleFacts = await tx.workRules.facts(), rule = rules.find(item => item.documentId === document.id);
  if (!rule) return null;
  const { by, decides } = tx.workRules, isUser = decides && by !== null && by === owner;
  const inForce = document.status === "archived" || !document.adoptedRevisionId ? null : document.adoptedRevisionId;
  // Nothing counted, and nothing will.
  if (change.as === "archive" && !inForce || change.as === "restore" && !document.adoptedRevisionId) return rule;
  const next = change.as === "archive" ? null : change.as === "restore" ? await tx.getDocumentRevision(document.id, document.adoptedRevisionId!) : change.revision;
  if (change.as !== "archive") {
    const wrong = next ? cannotBeRule(document, next) ?? tx.workRules.problem(rule.name, next.body!) : "点过头的那一版不在了";
    if (wrong) throw new DomainError("RULE_TEXT_INVALID", `这份是规矩「${rule.name}」，这一版不能生效：${wrong}。`);
  }
  if (isUser) return rule;

  const team = improvement ? await improvementTeam(tx, improvement) : { seats: [], leaders: [], leaderNames: [] }, isLeader = (actorId: string) => team.leaders.includes(actorId);
  const askUser = owner ? "请使用者本人来点。" : "配置里没写使用者是谁（projectOwners），请实例管理员补上。";
  if (by === null) throw no(`这份是规矩「${rule.name}」。这一步是系统自动做的，没有人点过头。请统筹或者使用者本人来。`);
  if (!decides || !isLeader(by)) throw no(`这份是规矩「${rule.name}」，换一版、退回、撤下、恢复，都只能由统筹或者使用者本人来。单开的归档、恢复权在这里不算。`);
  // Whoever takes a version away has to count as much as whoever let it count. The text of an earlier one takes the present one away as well, whichever way it is put back.
  const before = change.as === "agree" || change.as === "return" ? await tx.lastAgreement(document.id, { body: change.revision.body! }) : null;
  if (change.as !== "agree" || inForce && before) {
    const agreed = document.adoptedRevisionId ? await tx.documentDecision(document.id, document.adoptedRevisionId) : null;
    if (document.adoptedRevisionId && !(agreed && isLeader(agreed.actorId))) throw no(`规矩「${rule.name}」生效的那一版不是统筹点的头，要拿掉它、退回旧的或者恢复它，${askUser}`);
    // A newer version of the Leader's own stands in front of the user's, and does not make that one the Leader's to undo.
    const theirs = await tx.lastAgreement(document.id, { except: team.leaders });
    if (change.as === "archive" && theirs) throw no(`规矩「${rule.name}」以前有一版不是统筹点的头，撤下会连它一起拿掉，${askUser}`);
    if (before && theirs && before.createdAt < theirs.createdAt) throw no(`规矩「${rule.name}」要换回的这一版太旧了：在它后面还有一版不是统筹点的头。统筹最远退到那一版，再往前${askUser}`);
    if (change.as === "restore" && !isLeader(await tx.archivedBy(document.id) ?? "")) throw no(`规矩「${rule.name}」不是统筹撤下的，要恢复它，${askUser}`);
  }
  if (change.as === "archive") return rule;
  if (change.as === "return") {
    const agreed = await tx.documentDecision(document.id, change.revision.id);
    if (rule.asks === "user") throw no(`规矩「${rule.name}」要使用者点头：配置里写了这份归使用者点头。${askUser}`);
    if (!agreed || agreed.actorId !== owner && !isLeader(agreed.actorId)) throw no(`要退回的那一版，统筹和使用者都没点过头。${askUser}`);
    return rule;
  }
  if (change.as === "agree" && change.revision.author === by) throw no(`规矩「${rule.name}」的这一版是你写的，写的人不能给自己点头。${askUser}`);
  const needed = await agreedToBy(tx, rule, next!, team);
  if (needed.by === "user") throw no(`规矩「${rule.name}」的这一版要使用者点头：${needed.why}。${askUser}`);
  return rule;
}
