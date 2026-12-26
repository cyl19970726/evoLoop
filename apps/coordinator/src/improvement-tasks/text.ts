// What the service says about an 改进任务 that stands still. Who can do what is said first; the command an agent needs stands on its own last line. No
// "so many days late": the same message may be tried again tomorrow.
import type { ImprovementChase, ImprovementWatch } from "@evoloop/core";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import { AGREE, beijing, NOT_NOW } from "@evoloop/core";

const cut = (text: string, limit: number) => text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
const lines = (...parts: (string | false | null)[]) => parts.filter(Boolean).join("\n");
export const AGREE_OPTIONS = [AGREE, NOT_NOW], STUCK_OPTIONS = ["换个人", "先放下", "再等几天"];

const stands = (chase: ImprovementChase): string => chase.stage === "undo" ? `「${chase.title}」试下来不好，说了要撤掉，现在还没有收掉。`
  : chase.stage === "look" ? `「${chase.title}」约好 ${beijing(chase.look!.plan.dueAt)}看结果，现在还没有结论。`
  : chase.handedIn ? `「${chase.title}」说好 ${chase.installBy} 装上，交了装上的凭据，现在还没有人核过。`
  : `「${chase.title}」说好 ${chase.installBy} 装上，现在还没有交装上的凭据。`;
const commands = (projectId: string, chase: ImprovementChase, more: string) => `（智能体用：evoloop task ${chase.taskId} --project ${projectId} 读全文；${more}）`;

/** To whoever has to move. */
export function firstText(projectId: string, chase: ImprovementChase): string {
  if (chase.stage === "undo") return lines(`【改进任务该撤了】${stands(chase)}`, "请把装的地方换回原样，再告诉统筹撤了、到哪看得出来，由统筹取消这件任务。不用改好，也不用再交付。", commands(projectId, chase, "撤完不用交付"));
  if (chase.stage === "look") return lines(`【改进任务该看结果了】${stands(chase)}`, `请到${chase.look!.plan.where}看一眼，跟正文里“以前的数”比，给一个结论：`,
    "- 留下：记一条真用记录，结果写好用。", "- 撤掉：记一条真用记录，结果写不好，写清看到了什么。", "- 还看不出：告诉统筹为什么，由统筹写下一个看的日子。没写新日子，就还算没有结论。",
    commands(projectId, chase, `task.liveUse.record，deliveryId ${chase.look!.deliveryId}，result 填 good 或 bad`));
  if (chase.handedIn) return lines(`【改进任务等你核】${stands(chase)}`, "请到装的地方看一眼：是不是真装上了，和正文写的一不一样；再打开“谁提的”那一行写的原话对一遍。对不上就不通过。",
    commands(projectId, chase, `observation.record，deliveryId ${chase.handedIn}`));
  return lines(`【改进任务过了装上的日子】${stands(chase)}`, "装好了，就交一份文档：装在哪、什么时候装的、到哪看得出来。装不上，告诉统筹卡在哪，由统筹改日子或者换人。", commands(projectId, chase, "交的时候用 delivery.record"));
}

/** Who was told before, and whether anything reached them. */
const before = (chase: ImprovementChase, reached: boolean) => !chase.first ? "" : reached ? `已经叫过 ${chase.first.name}。` : `该动手的是 ${chase.first.name}，但是叫不到：没有会话，或者会话收不了消息。`;

/** To the Leader. */
export function leaderText(projectId: string, chase: ImprovementChase, reached: boolean): string {
  const wake = chase.first && !reached ? "先把这个席位开起来，或者换一个叫得到的人。" : "";
  const decide = chase.stage === "undo" ? "请看一眼撤了没有：撤了就取消这件任务，取消了下一件才能开始；没撤就催，或者换个人撤。"
    : chase.stage === "look" ? "请你定：催一个结论，或者改约一个人。还看不出，就写下一个看的日子，写清理由。"
    : chase.first ? "请你定：换个人、改日子，还是收掉。开了工要改日子，先退回待办，改完再派一次。" : "它还没有派出去。请你定：现在派、改日子，还是收掉。";
  return lines(`【改进任务没动】${stands(chase)}${before(chase, reached)}`, wake + decide, "一直没动，系统会去问使用者。",
    commands(projectId, chase, chase.stage === "look" ? "改约和改日子都用 task.liveUse.plan" : "收掉用 task.cancel，退回待办用 task.reopen"));
}

/** To the user, in 等你处理. What they answer goes to the Leader. `same`: the Leader is the one who has it, and was told as such. */
export function userQuestion(chase: ImprovementChase, reached: { first: boolean; leader: boolean; same: boolean }): { subject: string; question: string } {
  const also = chase.first ? "也" : "", leader = reached.same ? "" : reached.leader ? `${also}告诉过统筹。` : `统筹${also}叫不到。`;
  return { subject: cut(`改进任务没动：${chase.title}`, 240), question: cut(lines(stands(chase), before(chase, reached.first) + leader,
    "你怎么答，会转给统筹去办。", chase.stage === "look" && "你自己看过了，也可以直接在这件任务的页面上记“好用”或者“不好”。"), 4000) };
}
/** The one who agreed to look is the user. */
export function userLook(chase: ImprovementChase): { subject: string; question: string } {
  return { subject: cut(`到日子该看了：${chase.title}`, 240), question: cut(lines(`${stands(chase)}约的是你看。`, `到${chase.look!.plan.where}看一眼，再到这件任务的页面上记“好用”或者“不好”。`, "看不成，就在这里选一个，会转给统筹去办。"), 4000) };
}

/** What is asked before anybody starts. The whole text goes with it: that is what they say yes to. */
export function agreeQuestion(item: ImprovementWatch["ask"][number]): { subject: string; question: string } {
  const text = stripAcceptanceBlock(item.content).trim(), room = 3500;
  return { subject: cut(`改进任务要你点头：${item.title}`, 240),
    question: lines(`为什么要问你：${item.why}。`, `答“${AGREE}”，统筹才能派出去；一次只试一处，到日子有人回来看，不好就撤。答“${NOT_NOW}”，就先不动。`, text.length > room ? "下面是这件任务的正文，没放完，剩下的在这件任务的页面上。" : "下面是这件任务的正文。") + `\n\n${cut(text, room)}` };
}
export const turnText = (projectId: string, turn: { taskId: string; title: string }): string =>
  lines(`【轮到这件改进任务了】前一件试完了，「${turn.title}」可以派了。`, "派以前看一眼“哪天装”和“哪天看”还对不对，不对先改。", `（智能体用：evoloop task ${turn.taskId} --project ${projectId} 读全文；line.append 派出去）`);
