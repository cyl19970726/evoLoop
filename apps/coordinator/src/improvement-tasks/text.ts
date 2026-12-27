// What the service says about an 改进任务 that stands still. Who can do what is said first; the command an agent needs stands on its own last line. No
// "so many days late": the same message may be tried again tomorrow.
import type { DecisionReaderBrief } from "@evoloop/contracts/decision-requests";
import { BLOCK_END, BLOCK_HEADING, BLOCK_START, stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import { AGREE, beijing, briefAbout, improvementInShort, NOT_NOW, plainHeadings, type ImprovementChase, type ImprovementWatch } from "@evoloop/core";

/** Never through the middle of a character: half of one cannot be stored. */
const cut = (text: string, limit: number) => text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
const lines = (...parts: (string | false | null)[]) => parts.filter(Boolean).join("\n");
const WAIT = "再等几天", UNDO = "先撤掉";
/** Once it may be in place it is never just dropped: nobody would know whether it is any good. So it is taken out again, or somebody else looks. */
const STUCK = { install: ["换个人装", "先不做了", WAIT], again: ["换个人装", UNDO, WAIT], once: ["换个人装", UNDO, WAIT], check: ["换个人核", UNDO, WAIT], look: ["换个人看", UNDO, WAIT], undo: ["换个人撤", WAIT] };
export const AGREE_OPTIONS = [AGREE, NOT_NOW], STUCK_OPTIONS = Object.values(STUCK);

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

/** Cancelled as it is, it would be left where it was put. The Leader reads it when told, and once more under what the user answered: the whole question comes with that. */
const LOOK_FIRST = "以前说装上过，取消以前先看一眼装的地方，还在就先换回去。";
const mayStand = (chase: ImprovementChase): boolean => !!chase.installedOnce || chase.triedBad;
/** To the Leader. `asked`: it already stands with the user. */
export function leaderText(projectId: string, chase: ImprovementChase, reached: boolean, asked: boolean): string {
  const wake = chase.first && !reached ? "先把这个席位开起来，或者换一个叫得到的人。" : "";
  const decide = chase.stage === "undo" ? `请看一眼撤了没有：撤了就取消这件任务，取消了${chase.place.groups ? these(chase.place.groups) : "各个群"}的下一件才能开始；没撤就催，或者换个人撤。`
    : chase.stage === "look" ? "请你定：催一个结论，或者改约一个人。还看不出，就写下一个看的日子，写清理由。"
    : chase.first ? "请你定：换个人、改日子，还是收掉。开了工要改日子，先退回待办，改完再派一次。"
    : { not_given_out: "请你定：现在派、改日子，还是收掉。", not_started: "开工要统筹或者使用者来点，手上有它的人点不了。请你定：现在开工、改日子，还是收掉。",
      no_holder: "请你定：交给谁接着做，还是收掉。", no_checker: "请你定：找一个没参与过的人去核，还是收掉。" }[chase.nobody!];
  return lines(`【改进任务没动】${stands(chase)}${before(chase, reached)}`, wake + decide, mayStand(chase) && LOOK_FIRST, asked ? "使用者那里已经问过。" : "一直没动，系统会去问使用者。",
    commands(projectId, chase, chase.stage === "look" ? "改约和改日子都用 task.liveUse.plan" : "收掉用 task.cancel，退回待办用 task.reopen"));
}

/** What the user reads: which thing is in the title and nowhere else, then what happened, who was told, and what comes of an answer and of none. */
export interface Question { subject: string; question: string; readerBrief: DecisionReaderBrief; options: string[] }
type Leader = { ready: boolean } | null;
/** `11月2日`, by the clock here; another year is written out. */
const dayOf = (at: string, now: string): string => { const [year, month, day] = beijing(at).slice(0, 10).split("-").map(Number); return `${year === Number(beijing(now).slice(0, 4)) ? "" : `${year}年`}${month}月${day}日`; };
const sentence = (text: string): string => /[。！？!?…]$/u.test(text) ? text : `${text}。`;
/** The card leaves out a line with an address in it. It says so there: the line is under it all the same. */
const shown = (line: string, instead: string): string => briefAbout("", "", [line]).facts.length ? line : instead;
/** The page shows the brief first and the whole question under it. */
const ask = (asks: string, title: string, options: string[], facts: string[], question: string): Question => ({ subject: cut(`${asks}：${title}`, 240), question: cut(question, 4000), readerBrief: briefAbout(asks, title, facts), options });

/** Under what is said, the text of the Task as it stands on its page. It is the end of the text that goes when there is no room: what is said above it stays. */
function withText(said: string, { content, acceptance }: { content: string; acceptance: string }, room: number): string {
  // Written as a paragraph, the acceptance is not in the text: it goes under it, for they say yes to that as well.
  const whole = stripAcceptanceBlock(content) === content.trimEnd() ? `${content.trimEnd()}\n\n${BLOCK_HEADING}\n\n${acceptance.trim()}` : content;
  const text = plainHeadings(whole.split("\n").filter(line => ![BLOCK_START, BLOCK_END].includes(line.trim())).join("\n").trim());
  return `${said}\n${text.length > room ? "下面是这件任务的正文，没放完，剩下的在这件任务的页面上。" : "下面是这件任务的正文。"}\n\n${cut(text, room)}`;
}

const MAY_STAND = "东西可能还装在那里";
const late = (chase: ImprovementChase) => chase.stage !== "install" ? chase.stage : chase.handedIn ? "check" as const : chase.turnedDown ? "again" as const : chase.installedOnce ? "once" as const : "install" as const;
/** What was given to nobody, or not begun: it holds no place, and unless it was in place before it is certainly not now. Anything else may be done and only not said. */
const notBegun = (chase: ImprovementChase): boolean => chase.nobody === "not_given_out" || chase.nobody === "not_started";
const another = (chase: ImprovementChase): string => chase.triedBad ? "上次没试好，这回" : "";
const happened = (chase: ImprovementChase, now: string): string => ({ install: () => `${another(chase)}说好 ${dayOf(chase.installBy!, now)} 装上，`, again: () => `${another(chase)}说好 ${dayOf(chase.installBy!, now)} 装上，核过说没装对，`,
  once: () => `${dayOf(chase.installedOnce!.at, now)} 说装上过，后来${{ changed: "又改动过", not_done: "又说没装成", put_back: chase.nobody === "not_given_out" ? "退回了" : "退回重做" }[chase.installedOnce!.since]}，`, check: () => `${dayOf(chase.handedInAt!, now)} 说装上了，`,
  look: () => `约好 ${dayOf(chase.look!.plan.dueAt, now)} 看有没有变好，`, undo: () => "试下来不好，说了要撤，到现在还没办完" })[late(chase)]();
/** Whether the Leader hears the answer now. */
const heard = (leader: Leader, you = ""): string => leader?.ready ? "统筹去办。" : leader ? `统筹现在没开，${you}等它开了再告诉它。` : `系统叫不到统筹，${you}要自己去告诉它。`;
const stays = (chase: ImprovementChase): string => { const { groups } = chase.place;
  return `它就一直停着${notBegun(chase) ? "" : !groups ? "，哪个群的下一件改进都开始不了" : `，${these(groups)}的下一件改进也开始不了`}。`; };
const these = (groups: readonly string[]): string => groups.length > 1 ? "这几个群" : "这个群";

/** To the user, in 等你处理. What they answer goes to the Leader. `same`: the Leader is the one who has it, and was told as such. */
export function userQuestion(chase: ImprovementChase, reached: { first: boolean; leader: boolean; same: boolean }, leader: Leader, now: string): Question {
  const at = late(chase), who = { install: "动手的人", again: "动手的人", once: "动手的人", check: "核对的人", look: "约好的人", undo: "动手的人" }[at], name = cut(shown(chase.first?.shown || who, who), 40); // Looked at whole: an id that was cut through is not known for one.
  const told = chase.nobody ? `${{ not_given_out: "还没有交给谁去做。", not_started: "交给人了，还没有开工。", no_holder: "看不出现在在谁手上。", no_checker: "没写由谁核对。" }[chase.nobody]}${reached.leader ? "告诉过统筹，没动。" : "统筹叫不到。"}`
    : !reached.first ? `${who}叫不到${reached.same ? "" : reached.leader ? "，也告诉过统筹" : "，统筹也叫不到"}。`
    : reached.same ? `叫过${name}，没动。` : reached.leader ? `叫过${name}，也告诉过统筹，都没动。` : `叫过${name}，没动。统筹叫不到。`;
  const facts = [`${happened(chase, now)}${{ install: notBegun(chase) ? "到现在还没装" : "到现在还没人说装好了", again: "到现在还没人说改好了", once: `到现在没人说装好了没有。${MAY_STAND}`, check: "还没有人去核对是不是真的", look: "到现在还没有结论", undo: "" }[at]}。`, told,
    `${leader?.ready ? "你选了，" : ""}${heard(leader, "你选了，")}不选，${stays(chase)}`];
  return ask({ install: "没装上", again: "没装上", once: "没装好", check: "没人核对", look: "没人看结果", undo: "没撤掉" }[at], chase.title, STUCK[at], facts,
    withText(lines(...facts, at === "look" && "你自己看过了，也可以直接在桌面客户端里这件任务的页面上记“好用”或者“不好用”。", mayStand(chase) && LOOK_FIRST), chase, 3000));
}
/** It is the user who has to move. */
export function userFirst(chase: ImprovementChase, leader: Leader, now: string): Question {
  const at = late(chase), then = "看完到桌面客户端里这件任务的页面上，记“好用”或者“不好用”。", last = `不想自己来，就在这里选一个，${heard(leader)}都不动，${stays(chase)}`;
  const first = `${happened(chase, now)}${{ install: "还等着你说装好了", again: "还等着你说改好了", once: `还等着你说装好了没有。${MAY_STAND}`, check: "约的是你核对", look: "约的是你看", undo: "，它在你手上" }[at]}。`;
  const done = "装好了，就告诉统筹装在哪、什么时候装的，由统筹登记。", how = { install: done, again: done, once: done, undo: "把装的地方换回原样，再告诉统筹。", look: `去看这里：${sentence(cut(chase.look?.plan.where ?? "", 300))}${then}`,
    check: "到装的地方看一眼：是不是真装上了，和正文写的一不一样。再到桌面客户端里这件任务的页面上，逐处点“看到了”或者“不对”，再按下面的按钮交上去。" }[at];
  const brief = at === "look" ? `${shown(`去看这里：${sentence(cut(chase.look!.plan.where, 50))}`, "去哪里看，写在详情里。")}${then}` : how;
  return ask({ install: "该你装了", again: "该你装了", once: "该你装了", check: "该你核对了", look: "该你看了", undo: "该你撤了" }[at], chase.title, STUCK[at], [first, brief, last], withText(lines(first, how, last, mayStand(chase) && LOOK_FIRST), chase, 3000));
}

type Last = NonNullable<ImprovementWatch["ask"][number]["last"]>;
/** The day is the one on which it was said to be in place: when it was put there is only written in what was handed in. */
const foundBad = ({ handedInAt, foundBy, since }: Last, now: string) => `上次${handedInAt ? ` ${dayOf(handedInAt, now)} 说装上了，` : ""}${shown(foundBy, "") ? cut(foundBy, 40) : foundBy}说不好${since ? "（后来又开过工，没有结论）" : ""}：`;
/**
 * What came of it the last time, before they are asked once more. Whether it was put back is not recorded: whoever reopens it writes that on a line of its
 * own (the page of the method says so), and where they did not, what they wrote is shown and nothing is made of it.
 */
export function lastTime(last: Last, now: string): [string, string] {
  const { seen, reopened } = last, back = reopened?.reason.match(/^\s*(?:[-*+]\s+)?换回去没有[^\S\n]*[:：][^\S\n]*(\S.*)$/m)?.[1];
  return [`${foundBad(last, now)}${sentence(cut(seen.replace(/\s+/gu, " ").trim(), 200))}`,
    `换回去没有：${back ? sentence(cut(back.trim(), 200)) : reopened ? `没单独写。${reopened.by ?? ""}退回时写的是“${cut(reopened.reason.replace(/\s+/gu, " ").trim(), 200)}”。` : "没有写。"}`];
}
/** What is asked before anybody starts. The whole text goes with it, the acceptance too: that is what they say yes to. */
export function agreeQuestion(item: ImprovementWatch["ask"][number], leader: Leader, now: string): Question {
  const last = item.last && lastTime(item.last, now), { fault, change } = improvementInShort(item.content);
  const becomes = change ? shown(sentence(cut(change, 80)), "写在详情里。") : "看详情里的正文。";
  const facts = last ? [shown(last[0], shown(`${foundBad(item.last!, now)}看到了什么，写在详情里。`, "上次的结果写在详情里。")), shown(last[1], "换回去没有：写在详情里。"), `这回改成：${becomes}${item.last!.sameChange ? "跟上次一样。" : ""}`]
    : [`毛病：${fault ? shown(sentence(cut(fault, 90)), "写在详情里。") : "写在详情里。"}`, `改成：${becomes}`, `点“${AGREE}”就开始试，不好会撤。不点，就不会开始。`];
  return ask(last ? "上次没试好，要不要再改" : "要不要改", item.title, AGREE_OPTIONS, facts, withText(lines(`为什么要问你：${sentence(cut(item.why, 300))}`, last && `这一处试过，没试好。以前答过“${AGREE}”的，也不算了。`, ...last ?? [],
    `点“${AGREE}”，就开始试。同一个群一次只试一处，前面还有在试的，就等它试完。到日子有人回来看，不好就撤。点“${NOT_NOW}”，就先不动。不点，就不会开始。`,
    !leader?.ready && heard(leader, "你答了，")), item, 3000 - (last?.join("").length ?? 0)));
}
export const turnText = (projectId: string, turn: { taskId: string; title: string }): string =>
  lines(`【轮到这件改进任务了】位置空出来了，「${turn.title}」可以派了。`, "派以前看一眼“哪天装”和“哪天看”还对不对，不对先改。", `（智能体用：evoloop task ${turn.taskId} --project ${projectId} 读全文；line.append 派出去）`);
