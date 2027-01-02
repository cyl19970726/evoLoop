/**
 * After a release the client says for the person that the stopped work is to be taken up again, or done another way. The words are owed from the moment the release is
 * asked for, and said once. An answer that did not come is followed here, outside any page: they go out the moment the stop is seen to be gone, not
 * whenever somebody happens to look at this agent again. Long after the press they do not go out at all: by then the person says them, or not.
 */
import { ownSessionChecksFixLead, ownSessionConflictFixLead, ownSessionWrittenFor } from "@evoloop/contracts/own-session-fix";
import type { ChatTarget, PendingOperation, Snapshot, Topic } from "../../../shared/bridge";
import type { ResourceTypes } from "../../../shared/resources";
import { ask } from "../../data/hooks";
import { topicValue, watchTopic } from "../../data/store";

export const goOnWords = "接着刚才停下的地方做完。", anotherWayWords = "换一种办法做，先用一句话说打算怎么做。";
/** Said by a button for the person: no name for the work. */
export const byButton = (words: string): boolean => [goOnWords, anotherWayWords].includes(words.trim()) || writtenFor(words);
/** Written by the service for its owner at a button of a pull request or of a review (contracts/own-session-fix.ts): a list and logs, no words of theirs. */
export const writtenFor = (words: string): boolean => ownSessionWrittenFor.some(lead => words.startsWith(lead));

/**
 * The one line that says which button such words came of, `who` pressing it, and what they list, one thing each. The last look after a change is the
 * third; words that announce it were not pressed for: the service went round by itself, the second time it had something changed.
 */
export function atButton(words: string, who: string): { line: string; listed: string[] } {
  const [lead = "", ...rest] = words.split("\n"), listed: string[] = [];
  const automatic = /（第 3 遍，最多三遍）。\s*$/.test(words);
  if (lead === ownSessionConflictFixLead) return { line: `${automatic ? "第 2 遍，服务" : who}让它解决冲突`, listed };
  while (/^\d+\. /.test(rest[listed.length] ?? "")) listed.push(rest[listed.length]!);
  const count = listed.length + Number(/^还有 (\d+) 项/.exec(rest[listed.length] ?? "")?.[1] ?? 0), checks = lead === ownSessionChecksFixLead;
  const what = checks ? count ? `修 ${count} 项检查` : "修检查" : count ? `改 ${count} 处` : "改";
  return { line: `${automatic ? "第 2 遍，" : who}让它${what}`, listed };
}

interface Owed {
  spaceId: string; sessionId: string; target: ChatTarget; cause: string;
  /** What is said once it is let go: of the button pressed last. */
  words: string;
  /** The stopped Turn, and when the release was last asked for. */
  turnId: string; at: number;
  /** Releases asked for and not answered yet: more than one where it was pressed on two pages. */
  asking: number;
  /** The last release asked for that nobody has confirmed. */
  operationId: string | null;
  stop: (() => void) | null;
}
const owed = new Map<string, Owed>();
const keyOf = (spaceId: string, sessionId: string) => `${spaceId}:${sessionId}`;
/** A computer closed and opened the next day says nothing the person asked for yesterday. */
const owedFor = 10 * 60_000;

/** The stops whose work was taken up for the person: their cards offer it no more. */
const said = new Map<string, { turnId: string; cause: string }>(), watchers = new Set<() => void>();
export const watchSaid = (watcher: () => void): (() => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };
export const saidFor = (spaceId: string, sessionId: string): { turnId: string; cause: string } | undefined => said.get(keyOf(spaceId, sessionId));

function drop(key: string): Owed | undefined {
  const item = owed.get(key);
  item?.stop?.();
  owed.delete(key);
  return item;
}

/** The release went through. */
export function goOn(spaceId: string, sessionId: string): void {
  const key = keyOf(spaceId, sessionId), item = drop(key);
  if (!item || Date.now() - item.at > owedFor) return;
  said.set(key, { turnId: item.turnId, cause: item.cause });
  for (const watcher of watchers) watcher();
  void ask("chat.send", { spaceId, target: item.target, content: item.words, whenBusy: "queue" });
}

/** The person said what comes next themselves, by a button of the stopped Turn's card: go on, or another way. */
export function saidGoOn(spaceId: string, sessionId: string): void { drop(keyOf(spaceId, sessionId)); }

/** A release is being asked for; its answer decides what becomes of the words. */
export function oweGoOn(spaceId: string, sessionId: string, target: ChatTarget, cause: string, turnId: string, words: string): void {
  const key = keyOf(spaceId, sessionId), before = owed.get(key), at = Date.now();
  before?.stop?.();
  owed.set(key, before?.cause === cause ? { ...before, turnId, at, words, asking: before.asking + 1, stop: null } : { spaceId, sessionId, target, cause, turnId, at, words, asking: 1, operationId: null, stop: null });
}

/** This release did nothing. Another one still on its way may; an earlier one that nobody has confirmed is still followed. */
export function notReleased(spaceId: string, sessionId: string): void {
  const item = owed.get(keyOf(spaceId, sessionId));
  if (item) item.asking--;
  if (item?.operationId) follow(item);
  else if (!item?.asking) drop(keyOf(spaceId, sessionId));
}

/** Nobody knows whether it was released: watch the stop, and the release itself, until one of them says. */
export function releaseUnconfirmed(spaceId: string, sessionId: string, operationId: string): void {
  const item = owed.get(keyOf(spaceId, sessionId));
  if (!item) return;
  item.asking--;
  item.operationId = operationId;
  follow(item);
}

/** The release that was followed did nothing. */
function endFollowing(item: Owed): void {
  item.stop?.();
  item.stop = item.operationId = null;
  if (!item.asking) owed.delete(keyOf(item.spaceId, item.sessionId));
}

function follow(item: Owed): void {
  item.stop?.();
  const { spaceId, sessionId, cause, operationId } = item, key = keyOf(spaceId, sessionId);
  const stopTopic: Topic = { kind: "resource", spaceId, ref: { name: "recovery", id: sessionId } }, operationsTopic: Topic = { kind: "operations", spaceId };
  const latest = () => topicValue(stopTopic) as Snapshot<ResourceTypes["recovery"]> | undefined;
  /** Once the release is no longer asked about: the reading that was there then. A later one that still says stopped ends the waiting. */
  let settled: { readAt: string | null } | null = null, timer: ReturnType<typeof setTimeout> | null = null;
  const look = () => {
    if (owed.get(key) !== item || item.operationId !== operationId) return;
    const snapshot = latest(), gate = snapshot?.data?.gate;
    if (snapshot?.data && gate?.phase !== "blocked") { goOn(spaceId, sessionId); return; }
    // Stopped again for something else: that stop has its own card.
    if (gate && gate.causeId !== cause) { drop(key); return; }
    const operations = topicValue(operationsTopic) as PendingOperation[] | undefined, row = operations?.find(each => each.operationId === operationId);
    if (row?.state === "refused") { endFollowing(item); return; }
    if (settled) { if (snapshot && snapshot.readAt !== settled.readAt) endFollowing(item); return; }
    if (!operations || row || timer) return;
    // Applied, or let go because the service never heard of it. A reading under way may be older than that: the one after a moment counts.
    timer = setTimeout(() => {
      timer = null;
      settled = { readAt: latest()?.readAt ?? null };
      void ask("resource.refresh", { spaceId, ref: { name: "recovery", id: sessionId } });
    }, 3000);
  };
  const fold = (_: unknown, message: unknown) => message;
  const leave = [watchTopic(stopTopic, look, fold), watchTopic(operationsTopic, look, fold)];
  item.stop = () => { if (timer) clearTimeout(timer); for (const each of leave) each(); };
  look();
}
