/**
 * Three layers of done (DEC-073), the parts that are not tied to one command: acceptance items and their rendering, the check
 * before dispatch, what was seen, and who may record a real use.
 */
import { BLOCK_END, BLOCK_HEADING, BLOCK_START, stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
export { stripAcceptanceBlock };
import { hasDecisionAuthority, pullRequestUrl, sendsNothingBack, type AcceptanceItem, type ConsumerObservation, type Delivery, type LiveUseRecord, type LiveUseStore, type Principal } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";

// Markdown link definitions render as nothing. HTML comments would show: the task page renders with HTML off.
const UNWRITTEN = "（没写）";
const MAX_ACCEPTANCE = 4000;
const MAX_CONTENT = 65536;

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();
const cell = (value: string | undefined): string => oneLine(value ?? UNWRITTEN).replaceAll("|", "\\|");

/** The items as the numbered conditions `acceptance` already holds, so per-condition results keep their numbers. */
export function renderAcceptance(items: readonly AcceptanceItem[], notPass: string | undefined): string {
  const list = items.map((item, i) => `${i + 1}. 怎么试：${oneLine(item.how ?? UNWRITTEN)}；应该看到：${oneLine(item.expect ?? UNWRITTEN)}`).join("\n");
  const text = notPass ? `${list}\n\n什么不算过：${oneLine(notPass)}` : list;
  if (text.length > MAX_ACCEPTANCE)
    throw new DomainError("ACCEPTANCE_ITEMS_TOO_LONG", `验收条目排出来有 ${text.length} 字，超过 ${MAX_ACCEPTANCE}。把每条写短，细节放正文。`);
  return text;
}

/** The body with its generated table rewritten whole. */
export function contentWithAcceptance(content: string, items: readonly AcceptanceItem[] | undefined, notPass: string | undefined): string {
  if (!items) return content;
  const table = ["| # | 怎么试 | 应该看到 |", "| --- | --- | --- |",
    ...items.map((item, i) => `| ${i + 1} | ${cell(item.how)} | ${cell(item.expect)} |`)].join("\n");
  const block = [BLOCK_START, "", BLOCK_HEADING, "", table, ...notPass ? ["", `什么不算过：${oneLine(notPass)}`] : [], "", BLOCK_END].join("\n");
  const body = `${stripAcceptanceBlock(content)}\n\n${block}\n`;
  if (body.length > MAX_CONTENT) throw new DomainError("ACCEPTANCE_ITEMS_TOO_LONG", `正文加验收表超过 ${MAX_CONTENT} 字。`);
  return body;
}

/** Refuses to dispatch or start a Task whose items are not written out; says which item lacks which side. A Task without items passes. */
export async function assertAcceptanceComplete(reader: Reader, taskId: string): Promise<void> {
  const proposal = await reader.getTaskProposal(taskId);
  const items = proposal?.acceptanceItems;
  if (!items) return;
  const gaps = items.flatMap((item, i) => {
    const lacking = [...item.how ? [] : ["怎么试"], ...item.expect ? [] : ["应该看到"]];
    return lacking.length ? [`第 ${i + 1} 条缺“${lacking.join("”和“")}”`] : [];
  });
  if (gaps.length)
    throw new DomainError("ACCEPTANCE_ITEM_INCOMPLETE", `验收条目还没写全，不能派也不能开工：${gaps.join("；")}。用 task.update 的 acceptanceItems 补上。`);
  if ((proposal.taskSize ?? "normal") !== "small" && !proposal.notPass)
    throw new DomainError("NOT_PASS_REQUIRED", "平常的和难的任务还要写“什么不算过”（notPass），不能派也不能开工；是小事就写 taskSize: small。");
}

/**
 * A verdict says nothing about what was seen: stock phrases, punctuation and spaces aside, at least two characters must be left.
 * Refusing a real short sentence (列表出来了, 返回 200) costs more than letting an empty one through. Longer phrases come first.
 */
const verdictWords = /没有任何问题|没有问题了|已经确认过|功能测试全部完成|所有测试通过|全部测试通过|测试已通过|看起来没问题|测试通过|验证通过|全部正常|验收通过|功能正常|全部通过|全部完成|确认无误|已确认|已验证|验证过|已通过|通过了|通过|符合预期|一切正常|没有问题|没问题|正常|符合|可以|好的|好|见上面|见上|如上|同上|\b(?:all tests pass(?:ed)?|looks good|ok|okay|pass|passed|good|yes|fine|done|verified|lgtm)\b/g;
export const saysWhatWasSeen = (value: string | undefined): boolean =>
  [...(value ?? "").toLowerCase().replace(verdictWords, "").replace(/[\p{P}\p{S}\s]+/gu, "")].length >= 2;
/** What to write instead, for a record of use and for a condition of an acceptance alike. */
export const writeWhatWasSeen = "写你看到了什么（页面上出现了什么、命令返回了什么），只写“通过”“好”“见上”不算。";

/** A time as a person reads it. */
export const beijing = (iso: string): string => `${new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric",
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso))}（北京时间）`;

/**
 * Who is agreed to use it must be an identity that exists, written exactly (another case is another name), and the date must
 * still be to come. Without a way to look identities up (unit fixtures) only the date is checked.
 */
export async function assertAgreedUse(projectId: string, plan: { by: string; dueAt: string }, now: string,
  isProjectActor: ((projectId: string, actorId: string) => Promise<boolean>) | undefined): Promise<void> {
  if (isProjectActor && !await isProjectActor(projectId, plan.by))
    throw new DomainError("LIVE_USE_NOT_ALLOWED", `项目里没有叫“${plan.by}”的身份（大小写也要一致）。约一个现有的身份。`);
  if (Date.parse(plan.dueAt) <= Date.parse(now))
    throw new DomainError("LIVE_USE_NOT_ALLOWED", `约的时间已经过了（${beijing(plan.dueAt)}），写一个以后的时间。`);
}

/** Whether any Delivery of the Task named a pull request: then `used` also needs it on the main line. */
export const deliveredPullRequest = (deliveries: readonly Pick<Delivery, "artifactRef">[]): boolean =>
  deliveries.some(delivery => !!pullRequestUrl(delivery.artifactRef) || /^#\d{1,9}$/.test(delivery.artifactRef.trim()));

type Judged = Pick<ConsumerObservation, "result" | "reviewVerdict" | "conditionReview">;

/** Whether an observation sends the Delivery back to its author. Not yet checkable, or waiting for the user's decision, does not. */
export const sendsBack = (observation: Judged, flowName?: string | null): boolean => observation.result === "failed" ||
  observation.result === "notUsed" && observation.reviewVerdict !== "owner" && !sendsNothingBack(observation, flowName);

/** What one answer to a Delivery says of it, by somebody who tried it or, with `use`, by one who used it for real. A review that passed is a step on the way there and says neither. */
export const answerSays = (said: { use: "good" | "bad" } | (Pick<Judged, "result"> & { reviewVerdict?: Judged["reviewVerdict"] | null; conditionReview?: unknown }), flowName: string | null): "back" | "used" | null => {
  if ("use" in said) return said.use === "bad" ? "back" : "used";
  if (sendsBack({ result: said.result, ...(said.reviewVerdict && { reviewVerdict: said.reviewVerdict }), ...(said.conditionReview ? { conditionReview: said.conditionReview as NonNullable<Judged["conditionReview"]> } : {}) }, flowName)) return "back";
  return said.result === "used" && said.reviewVerdict !== "pass" ? "used" : null;
};

/** The observation a handed-over Delivery is judged by: the latest one that says something, in the order they were recorded. */
export const judgingObservation = <T extends Judged>(observations: readonly T[], flowName?: string | null): T | undefined =>
  observations.filter(observation => observation.result === "used" || sendsBack(observation, flowName)).at(-1);

/**
 * Whether a Delivery was sent back, by real use or by its judging observation: the one answer behind "is the handover still good".
 * `task_delivery_sent_back` (migration 200) is the same rule in SQL, and a test runs the two over the same cases.
 */
export function deliverySentBack(observations: readonly Judged[], uses: readonly Pick<LiveUseRecord, "result">[], flowName?: string | null): boolean {
  const judging = judgingObservation(observations, flowName);
  return uses.some(use => use.result === "bad") || !!judging && judging.result !== "used";
}

/**
 * The Deliveries of the current round of a `used` Task: those after the last one that was handed over and then sent back. That one's
 * pull request is merged already, so its fix arrives as a new one; one round keeps one pull request, as a `merged` Task does.
 */
export async function currentRound<T extends Pick<Delivery, "id">>(reader: Reader, taskId: string, deliveries: readonly T[]): Promise<T[]> {
  if (!reader.liveUse) return [...deliveries];
  const flowName = (await reader.getTaskProposal(taskId))?.flowName;
  const observations = await reader.listObservations(taskId), uses = await reader.liveUse.listLiveUses(taskId);
  for (let i = deliveries.length - 1; i >= 0; i--) {
    const { id } = deliveries[i]!;
    if (deliverySentBack(observations.filter(item => item.deliveryId === id), uses.filter(item => item.deliveryId === id), flowName) &&
        await reader.liveUse.getHandover(id)) return deliveries.slice(i + 1);
  }
  return [...deliveries];
}

/**
 * Whether the caller is the user themself, who may record any Task's use: a person's credential, never an agent's. With a
 * project owner configured only that one; without one, a person who decides about Tasks.
 */
export const isProjectUser = (principal: Principal, projectId: string, projectOwner: string | null): boolean =>
  principal.identityKind === "human" &&
  (projectOwner ? principal.actorId === projectOwner : hasDecisionAuthority(principal, projectId, "task"));

export function liveUseStore(reader: Reader): LiveUseStore {
  if (!reader.liveUse) throw new DomainError("LIVE_USE_UNAVAILABLE", "this store keeps no handovers or live-use records");
  return reader.liveUse;
}

/** What `used` adds to closing: a good record of real use on this Delivery, and no bad one. */
export async function requireGoodLiveUse(reader: Reader, taskId: string, deliveryId: string): Promise<void> {
  const records = (await liveUseStore(reader).listLiveUses(taskId)).filter(record => record.deliveryId === deliveryId);
  if (records.some(record => record.result === "bad"))
    throw new DomainError("LIVE_USE_MISSING", "这份交付真用下来不好，任务在返工；改好重新交付、再真用一次才能关闭。");
  if (!records.some(record => record.result === "good"))
    throw new DomainError("LIVE_USE_MISSING", "交了，等真用：这次交付还没有人记过“好”的真用。约定的使用者记过后才能关闭。\n（智能体用：task.liveUse.record）");
}
