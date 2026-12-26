/**
 * What is sent from a Task's page is written down first, under the operation ID it goes with. Left, reopened or with the answer lost, the page
 * asks what became of that ID; nothing is sent a second time on a guess, and nothing is called done on one.
 */
import type { TaskDetail } from "@evoloop/contracts";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import type { OperationStanding } from "../../../shared/bridge";
import { askSentPrefix, taskTakenPrefix } from "../../../shared/draft-keys";
import { refusalWords } from "../agent/words";
import { currentDelivery } from "./model";

export interface Kept { operationId: string; said: string[] }

/**
 * What the service has taken and a reading does not show yet, by the delivery or revision it is of. Kept until one does, so that leaving the
 * page or the app does not bring the button back.
 */
export const takenKey = (taskId: string, of: string, what: string) => `${taskTakenPrefix}${taskId}:${of}:${what}`.slice(0, 200);
/** The same, for what was kept while it was on its way. */
export const takenFor = (key: string) => key.replace(/^task-out:/, taskTakenPrefix).replace(/^task-say:([^:]+):([^:]+):/, `${taskTakenPrefix}$1:$2:say:`).slice(0, 200);

/** A list that was kept among what was said: the ids read before a press, or what was marked. */
export function readList<T>(text: string | undefined): T[] {
  try { const value: unknown = JSON.parse(text ?? "[]"); return Array.isArray(value) ? value as T[] : []; } catch { return []; }
}

/** One of mine is there that was not when this was said (`before`: the ids kept with it). */
export const newSince = (mine: readonly string[], before: string | undefined): boolean => { const known = readList<string>(before); return mine.some(id => !known.includes(id)); };

/**
 * Nothing waits for a record of what was taken any more (`key`: `task-done:<task>:<of>:<what>`): the Task as read has what was said, or has
 * gone past what it was said of. The second is only believed from a reading that is the latest (`current`).
 */
export function isOver(key: string, said: string[], detail: TaskDetail, me: string, current: boolean): boolean {
  const [, , of, what] = key.split(":");
  const observed = () => (detail.observations ?? []).filter(item => item.deliveryId === of && item.observer === me).map(item => item.id);
  const used = () => (detail.completion?.liveUse?.records ?? []).filter(item => item.deliveryId === of && item.actorId === me).map(item => item.id);
  const back = what === "opinion" ? newSince(observed(), said[1]) : what === "check" ? newSince(observed(), said[2]) : what === "use" ? newSince(used(), said[2])
    : what === "close" ? detail.task.state === "done" : what === "handoff" ? (detail.personalHandoff?.version ?? 0) > Number(said[2]) : false;
  if (back || !current) return back;
  if (of !== detail.revision.id && of !== currentDelivery(detail)?.id && of !== wordingKey(detail.revision)) return true;
  // A closed Task offers none of these boxes again, but for the one that says how it served.
  return what !== "use" && (detail.task.state === "done" || detail.task.state === "cancelled");
}

export function readKept(text: string | undefined): Kept | null {
  try {
    const { operationId, said } = JSON.parse(text ?? "") as Partial<Kept>;
    return typeof operationId === "string" && Array.isArray(said) && said.every(item => typeof item === "string") ? { operationId, said } : null;
  } catch { return null; }
}

/** Written down, then sent: however the sending ends, the ID is here to ask about. */
export function keptThenSent<T>(said: string[], keep: (kept: Kept) => void, send: (operationId: string) => Promise<T>): Promise<T> {
  const operationId = crypto.randomUUID();
  keep({ operationId, said });
  return send(operationId);
}

/** Words typed but not sent: of what was seen or thought of a delivery, and in the boxes of a question card. */
export const wordsKey = (taskId: string, deliveryId: string, what: "use" | "opinion") => `words:${taskId}:${deliveryId}:${what}`;
export const askWordsKey = (askId: string, part: string) => `ask:${askId}:${part}`.slice(0, 200);
/** Words sent from a question card to the Session that asked, until it is known what became of them. */
export const askSayKey = (askId: string) => `ask-say:${askId}`.slice(0, 200);
/** Words sent to the lead about one of the team, from that one's page. */
export const aboutSentKey = (memberId: string) => `about-sent:${memberId}`;
/**
 * An answer in one's own words that went out: its operation, and each box's key followed by what was sent from it. One record for each time it
 * was sent: said again before the first was confirmed, either may be the one that got there.
 */
export const askSentKey = (askId: string, operationId: string) => `${askSentPrefix}${askId}:${operationId}`.slice(0, 200);
export const askOfSent = (key: string) => key.slice(askSentPrefix.length).split(":")[0]!;
/** Where the card says that they got there, whichever card of that question is up. */
export const askSaidNote = (spaceId: string, askId: string) => `sent:${spaceId}:${askId}`;

/** Said in this window already, by what was said of what: the button does not come back to say the same words twice. */
const told = new Set<string>();
/** Asked to be said again: what was said is over. */
export const sayAnew = (key: string) => told.delete(key);
/** Words the client has not answered for yet. */
export const going = new Set<string>();

/**
 * A Task's words, in one short id: its body without the table the service writes, and what counts as done. What was said about setting work
 * going stands for these, not for a revision: the lead naming who tries it writes a new revision with the same words.
 */
export function wordingKey(revision: { content: string; acceptance: string }): string {
  let hash = 5381;
  for (const char of `${stripAcceptanceBlock(revision.content)}\u0000${revision.acceptance}`) hash = (Math.imul(hash, 33) ^ char.codePointAt(0)!) >>> 0;
  return `w${hash.toString(36)}`;
}

/** What is said of which Task, as it was written then: written anew, the same button says it anew. */
export const sayKey = (taskId: string, revisionId: string, what: string) => `task-say:${taskId}:${revisionId}:${what}`;

export type SayState = "reading" | "idle" | "waiting" | "told";
export const sayState = (key: string, kept: Kept | null | undefined): SayState =>
  told.has(key) ? "told" : kept === undefined ? "reading" : kept ? "waiting" : "idle";

/** Says it, unless it is said or on its way. Returns why the client did not take it, if it did not. */
export async function sayOnce<E>(key: string, words: string, kept: Kept | null | undefined, keep: (kept: Kept | null) => void,
  send: (operationId: string) => Promise<{ ok: true } | { ok: false; error: E }>): Promise<E | null> {
  if (kept !== null || told.has(key)) return null;
  let why: E | null = null;
  await keptThenSent([words, "going"], keep, async operationId => {
    going.add(operationId);
    const answer = await send(operationId);
    going.delete(operationId);
    if (answer.ok) keep({ operationId, said: [words, "handed"] });
    else { keep(null); why = answer.error; }
  });
  return why;
}

/** What has been learned of words on their way. Once it is known, they are no longer kept. */
export function heard(key: string, kept: Kept | null | undefined, standing: OperationStanding, keep: (kept: Kept | null) => void, took: (kept: Kept) => void) {
  const fate = fateOfWords(standing, kept?.said[1] === "handed");
  if (fate === "pending") return fate;
  if (fate === "said") { told.add(key); if (kept) took(kept); }
  keep(null);
  return fate;
}

/**
 * What words said from a button came to. `handed`: the client answered that it has them. Words leave the client once the service has them, so
 * finding nothing means "said" only then; without it the client may never have had them.
 */
export const fateOfWords = (standing: OperationStanding, handed: boolean): "said" | "pending" | "refused" | "unsure" =>
  standing.state === "refused" ? "refused" : standing.state === "pending" ? "pending" : standing.state === "applied" && handed ? "said" : "unsure";

/**
 * The Task page that is up, with what is current on it: its delivery and its revision (`now`, in that order: the marks of a verdict are kept by
 * the two), and its words (`wordingKey`). Null: no Task page is up.
 */
export type PageUp = { taskId: string; title: string; now: readonly string[]; words?: string } | null;

/**
 * Whether a record that no page will come back for can go, given what became of it. Left before the answer, it would count as not sent for as long
 * as this identity stays signed in. Keys are `task-out:<task>:<delivery>:…` and `task-say:<task>:<revision>:…`.
 */
export function finished(key: string, kept: Kept, standing: OperationStanding, page: PageUp): boolean {
  const [, kind, taskId, of] = /^task-(out|say):([^:]+):([^:]+):/.exec(key) ?? [];
  if (!kind || standing.state === "pending") return false;
  // What is current on the page that is up asks for itself and says what it hears; what is of an earlier one can never be said again.
  if (page && page.taskId === taskId) {
    if (page.now.includes(of!) || page.words === of) return false;
  } else if (kind === "say" ? fateOfWords(standing, kept.said[1] === "handed") !== "said" : standing.state !== "applied") return false;
  if (kind === "say" && fateOfWords(standing, kept.said[1] === "handed") === "said") told.add(key);
  return true;
}

/** Words that did not get through and that no page will say so about: which Task and why, and the words themselves. Told until the person has seen it. */
export interface Lost { line: string; words: string;
  /** Words of typed boxes, by place (0: the box has none), so that what is told later of the same box is put together with them. */ places?: Array<[place: number, words: string]> }
export const lostKey = (operationId: string) => `task-lost:${operationId}`;
/** What a note says of words that may have got there: whoever sums notes up must not call them unsent, or they are sent a second time. */
export const unsureWords = "不知道发出去没有";
export function readLost(text: string): Lost | null {
  try {
    const { line, words, places } = JSON.parse(text) as Partial<Lost>;
    if (typeof line !== "string" || typeof words !== "string") return null;
    const read = Array.isArray(places) && places.every(item => Array.isArray(item) && typeof item[0] === "number" && typeof item[1] === "string");
    return { line, words, ...read ? { places } : {} };
  } catch { return null; }
}

/**
 * One note for one box: what is told later takes the place of what was told before, place by place. Words that have grown are told once, as they
 * now are; words that share nothing with what was told of the place were written afresh, and neither is dropped.
 */
export function toldTogether(before: Lost | null, line: string, now: ReadonlyArray<[place: number, words: string]>): Lost {
  const all = [...before?.places ?? []];
  for (const [place, words] of now) {
    const at = all.findIndex(([of, said]) => of === place && (words.includes(said) || said.includes(words)));
    if (at < 0) all.push([place, words]);
    else if (words.includes(all[at]![1])) all[at] = [place, words];
  }
  all.sort((a, b) => a[0] - b[0]);
  return { line, words: all.map(([place, words]) => place ? `第 ${place} 处：${words}` : words).join("\n"), places: all };
}

/** What was sent from the Task's page: the verdict on a delivery, how it went in use, an opinion, or words to an agent by a button. */
export type Sent = "check" | "use" | "opinion" | "handoff" | "close" | "say";
const sentNames = { check: "的验收结果", use: "的使用反馈", opinion: "的意见", handoff: "的接手答复", close: "的收尾" } as const;

/** What has to be told of it. Null: it got through, or nothing is known yet. */
export function lostOf(sent: Sent, title: string, kept: Kept, standing: OperationStanding): Lost | null {
  const fate = sent === "say" ? fateOfWords(standing, kept.said[1] === "handed") : standing.state === "applied" ? "said" : standing.state === "pending" ? "pending" : "lost";
  if (fate === "said" || fate === "pending") return null;
  const [first = "", second = ""] = kept.said;
  const words = sent === "check" || sent === "handoff" ? second : sent === "use" ? `${first === "good" ? "好用" : "不好用"}：${second}` : first;
  if (fate === "unsure") return { line: `任务“${title}”上说的话，${unsureWords}，到对话里看一眼`, words };
  const why = standing.state === "refused" ? refusalWords(standing.error, "服务没有接受。") : "服务没有收到。";
  return { line: `任务“${title}”${sent === "say" ? "上说的话" : sentNames[sent]}没有交上去：${why}`, words };
}
