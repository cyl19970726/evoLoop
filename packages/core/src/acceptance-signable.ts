/**
 * An acceptance nobody could give is refused as it is written. It used to be found out at the Delivery: the person named may not sign for an agent, no
 * agent may sign in their name, and a person asked without saying for what is never shown that the Task waits on them.
 */
import type { AcceptanceMode, AcceptancePurpose } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";

/** Whether this identity is a person. Someone nobody can place (a Hub account, a name from before) is not known to be one. */
export type ActorIsHuman = (projectId: string, actorId: string) => Promise<boolean>;

export const acceptanceLinesToCopy = `"acceptanceTarget": "human",\n"acceptancePurpose": "acceptance"`;
/** An opinion is asked with a question at the head of the body; without it the person is never shown that anything waits on them. The blank lines are part of its form (taskOpinionPrompt). */
export const acceptanceAskingOnly = "只想问问意见：把 acceptance 换成 opinion，正文最前面再照这个写，空行要留：\n## 请你给意见\n\n决定：（眼下打算怎么做）\n\n问题：（要他回答的那一个问题）\n\n（原来的正文接在这里）\n";

/** A person named where an agent signs: the person may not, and no one else may in their name. */
export const personWhoCannotAccept = async (projectId: string, consumer: string | null | undefined, mode: AcceptanceMode | null | undefined, isHuman: ActorIsHuman): Promise<boolean> =>
  mode === "independent_agent" && !!consumer && await isHuman(projectId, consumer);

export async function acceptanceNobodyCouldGive(projectId: string,
  written: { consumer: string | null | undefined; mode: AcceptanceMode | null | undefined; purpose: AcceptancePurpose | null | undefined },
  isHuman: ActorIsHuman): Promise<DomainError | null> {
  if (written.mode === "human_required" && !written.purpose)
    return new DomainError("ACCEPTANCE_UNSIGNABLE", `写了要真人本人来验，没写请他做什么（网页表单里是“本人请求用途”）。请他验收，照抄这两行，consumer 写那位真人的身份：\n${acceptanceLinesToCopy}\n${acceptanceAskingOnly}`);
  if (await personWhoCannotAccept(projectId, written.consumer, written.mode, isHuman))
    return new DomainError("ACCEPTANCE_UNSIGNABLE", `consumer 写的 ${written.consumer} 是真人，验收方式却是由智能体验：到时候 ${written.consumer} 签不了，别人也签不了。` +
      `要 ${written.consumer} 本人验，照抄这两行：\n${acceptanceLinesToCopy}\n${acceptanceAskingOnly}要智能体验，consumer 换成那个智能体的业务身份，或者不写 consumer（修改任务时写 null）。`);
  return null;
}
