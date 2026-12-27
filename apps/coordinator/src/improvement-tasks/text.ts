// What the service says about an 改进任务 that stands still. Who can do what is said first; the command an agent needs stands on its own last line. No
// "so many days late": the same message may be tried again tomorrow.
import type { DecisionReaderBrief } from "@evoloop/contracts/decision-requests";
import { BLOCK_END, BLOCK_HEADING, BLOCK_START, stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import { AGREE, beijing, briefAbout, NOT_NOW, type ImprovementChase, type ImprovementWatch } from "@evoloop/core";

/** Never through the middle of a character: half of one cannot be stored. */
const cut = (text: string, limit: number) => text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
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

/** Who was told before, and whether anything reached them; or why there is nobody to tell. */
const before = (chase: ImprovementChase, reached: boolean): string => chase.first ? reached ? `已经叫过 ${chase.first.name}。` : `该动手的是 ${chase.first.name}，但是叫不到：没有会话，或者会话收不了消息。`
  : { not_given_out: "它还没有派出去。", not_started: "它分派了，还没有开工。", no_holder: "看不出它现在在谁手上：没有分派记录。", no_checker: "它没写由谁核。" }[chase.nobody!];

/** To the Leader. `asked`: it already stands with the user. */
export function leaderText(projectId: string, chase: ImprovementChase, reached: boolean, asked: boolean): string {
  const wake = chase.first && !reached ? "先把这个席位开起来，或者换一个叫得到的人。" : "";
  const decide = chase.stage === "undo" ? "请看一眼撤了没有：撤了就取消这件任务，取消了下一件才能开始；没撤就催，或者换个人撤。"
    : chase.stage === "look" ? "请你定：催一个结论，或者改约一个人。还看不出，就写下一个看的日子，写清理由。"
    : chase.first ? "请你定：换个人、改日子，还是收掉。开了工要改日子，先退回待办，改完再派一次。"
    : { not_given_out: "请你定：现在派、改日子，还是收掉。", not_started: "开工要统筹或者使用者来点，手上有它的人点不了。请你定：现在开工、改日子，还是收掉。",
      no_holder: "请你定：交给谁接着做，还是收掉。", no_checker: "请你定：找一个没参与过的人去核，还是收掉。" }[chase.nobody!];
  return lines(`【改进任务没动】${stands(chase)}${before(chase, reached)}`, wake + decide, asked ? "使用者那里已经问过。" : "一直没动，系统会去问使用者。",
    commands(projectId, chase, chase.stage === "look" ? "改约和改日子都用 task.liveUse.plan" : "收掉用 task.cancel，退回待办用 task.reopen"));
}

export interface Question { subject: string; question: string; readerBrief: DecisionReaderBrief }
type Leader = { ready: boolean } | null;
const passedOn = (leader: Leader): string => leader?.ready ? "你怎么答，会转给统筹去办。" : leader ? "统筹的会话现在没开，你的答复等它开了再转过去。" : "系统送不进统筹的会话，你的答复转不过去，要你自己告诉统筹。";
/** The page shows the brief first and the whole question under it. */
const ask = (asks: string, chase: ImprovementChase, facts: string[], more: string[] = []): Question => ({ subject: cut(`${asks}：${chase.title}`, 240), question: cut([...facts, ...more].filter(Boolean).join("\n"), 4000),
  readerBrief: briefAbout(asks, chase.title, facts) });

/** To the user, in 等你处理. What they answer goes to the Leader. `same`: the Leader is the one who has it, and was told as such. */
export function userQuestion(chase: ImprovementChase, reached: { first: boolean; leader: boolean; same: boolean }, leader: Leader): Question {
  const also = chase.first ? "也" : "", told = reached.same ? "" : reached.leader ? `${also}告诉过统筹。` : `统筹${also}叫不到。`;
  return ask("改进任务没动", chase, [stands(chase), before(chase, reached.first) + told, passedOn(leader)],
    chase.stage === "look" ? ["你自己看过了，也可以直接在桌面客户端里这件任务的页面上记“好用”或者“不好用”。"] : []);
}
/** It is the user who has to move. */
export function userFirst(chase: ImprovementChase, leader: Leader): Question {
  if (chase.stage === "look") return ask("到日子该看了", chase, [`${stands(chase)}约的是你看。`, `到${cut(chase.look!.plan.where, 300)}看一眼，再到桌面客户端里这件任务的页面上记“好用”或者“不好用”。`, `看不成，就在这里选一个。${passedOn(leader)}`]);
  if (chase.handedIn) return ask("改进任务等你核", chase, [`${stands(chase)}约的是你核。`, "到装的地方看一眼：是不是真装上了，和正文写的一不一样。再到桌面客户端里这件任务的页面上，逐处点“看到了”或者“不对”，再按下面的按钮交上去。", `核不了，就在这里选一个。${passedOn(leader)}`]);
  return ask(chase.stage === "undo" ? "改进任务该撤了" : "改进任务没动", chase, [`${stands(chase)}它在你手上。`, chase.stage === "undo" ? "把装的地方换回原样，再告诉统筹。" : "装好了，就告诉统筹装在哪、什么时候装的，由统筹登记。", `做不了，就在这里选一个。${passedOn(leader)}`]);
}

/**
 * What came of it the last time, before they are asked once more. Whether it was put back is not recorded: whoever reopens it writes that on a line of its
 * own (the page of the method says so), and where they did not, what they wrote is shown and nothing is made of it.
 */
export function lastTime(last: NonNullable<ImprovementWatch["ask"][number]["last"]>): [string, string] {
  const { seen, reopened } = last, back = reopened?.reason.match(/^\s*(?:[-*+]\s+)?换回去没有[^\S\n]*[:：][^\S\n]*(\S.*)$/m)?.[1];
  return [`${foundBad(last)}${cut(seen.replace(/\s+/gu, " ").trim(), 200)}`,
    `换回去没有：${back ? cut(back.trim(), 200) : reopened ? `没单独写。${reopened.by}退回时写的是“${cut(reopened.reason.replace(/\s+/gu, " ").trim(), 200)}”` : "没有写"}`];
}
/** The day is that of the evidence: when it was put in place is only said in there. */
const foundBad = ({ handedIn, foundBy, since }: Parameters<typeof lastTime>[0]) => `上次${handedIn ? ` ${beijing(handedIn).slice(0, 10)} 交的装上凭据，` : ""}${foundBy}判了不好${since ? "（后来又开过工，没有结论）" : ""}：`;
/** What is asked before anybody starts. The whole text goes with it, the acceptance table too: that is what they say yes to. */
export function agreeQuestion(item: ImprovementWatch["ask"][number], leader: Leader): Question {
  // Written as a paragraph, the acceptance is not in the text: it goes under it, for they say yes to that as well.
  const whole = stripAcceptanceBlock(item.content) === item.content.trimEnd() ? `${item.content.trimEnd()}\n\n${BLOCK_HEADING}\n\n${item.acceptance.trim()}` : item.content;
  const text = whole.split("\n").filter(line => ![BLOCK_START, BLOCK_END].includes(line.trim())).join("\n").trim(), last: string[] = item.last ? lastTime(item.last) : [], room = 3000 - last.join("").length, asks = "改进任务要你点头";
  const why = `为什么要问你：${cut(item.why, 300)}。`, changes = [...text.matchAll(/^\s*(?:[-*+]\s+)?改成\s*[:：]\s*(\S.*)$/gm)];
  // What has an address in it the card leaves out: it says so there, for the line is what they are asked again for.
  const card = item.last ? [last[0]!, last[1]!].map((said, at) => briefAbout(asks, "", [said]).facts.length ? said : at ? "换回去没有：写在详情里" : `${foundBad(item.last!)}看到了什么，写在详情里`) : [];
  return { subject: cut(`${asks}：${item.title}`, 240), readerBrief: briefAbout(asks, item.title, [...card, changes.length === 1 ? `改成：${changes[0]![1]}` : "", why, `答“${AGREE}”，统筹才能派出去；答“${NOT_NOW}”，就先不动`]),
    question: lines(why, item.last && `这一处试过，没试好，所以要问你。以前答过“${AGREE}”的，也不算了。`, ...last, `答“${AGREE}”，统筹才能派出去；一次只试一处，到日子有人回来看，不好就撤。答“${NOT_NOW}”，就先不动。`, !leader?.ready && passedOn(leader),
      text.length > room ? "下面是这件任务的正文，没放完，剩下的在这件任务的页面上。" : "下面是这件任务的正文。") + `\n\n${cut(text, room)}` };
}
export const turnText = (projectId: string, turn: { taskId: string; title: string }): string =>
  lines(`【轮到这件改进任务了】位置空出来了，「${turn.title}」可以派了。`, "派以前看一眼“哪天装”和“哪天看”还对不对，不对先改。", `（智能体用：evoloop task ${turn.taskId} --project ${projectId} 读全文；line.append 派出去）`);
