/** The hooks over `./kept`: kept like drafts on this computer, and asked about until the service has said. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChatTarget, CommandOutcome, OperationStanding, Reply } from "../../../shared/bridge";
import { partsSent, taskCheckKey, withoutPart } from "../../../shared/task-check";
import { draftText, DraftBox, writeDraft } from "../../data/draft";
import { useNote, writeNote } from "../../data/note";
import { ask, useLink, useOperations, useResource, useSpace } from "../../data/hooks";
import { refusalWords } from "../agent/words";
import { askOfSent, askSaidNote, askSayKey, fateOfWords, finished, going, heard, keptThenSent, lostKey, lostOf, readKept, readLost, sayAnew, sayOnce, sayState, takenFor, unsureWords, type Kept, type Lost, type PageUp, type Sent } from "./kept";
import { aboutSentPrefix, askSentPrefix, taskTakenPrefix } from "../../../shared/draft-keys";
import { everyMinute } from "../../../shared/day";
import { stillWaiting } from "../../../shared/team";

export const checking = "还没确认收到，正在核对。";
export const notReceived = "没送到，再点一次";

/** Undefined while it is being read: nothing is sent then. */
export function useKept(key: string): [kept: Kept | null | undefined, keep: (kept: Kept | null) => void] {
  const { id: spaceId } = useSpace(), box = useMemo(() => new DraftBox(spaceId, key), [spaceId, key]);
  const text = useSyncExternalStore(box.subscribe, box.kept);
  // Also from a page that was left: whichever box is on screen now is told.
  const keep = useCallback((kept: Kept | null) => (DraftBox.shown(spaceId, key) ?? box).type(kept ? JSON.stringify(kept) : ""), [box, spaceId, key]);
  return [useMemo(() => text === undefined ? undefined : readKept(text), [text]), keep];
}

/**
 * The record of what the service took, until what is read has it: `shown` says whether it does. Null: nothing is waited for; undefined: not
 * read yet, and nothing is to be pressed then.
 */
export function useTaken(key: string, shown: (said: string[]) => boolean): [taken: Kept | null | undefined, take: (kept: Kept) => void] {
  const [kept, keep] = useKept(key);
  const back = !!kept && shown(kept.said);
  useEffect(() => { if (back) keep(null); }, [back, keep]);
  return [back ? null : kept, keep];
}

export const readingBack = "已经记下，还在读回。";

/** Asks what became of an operation until there is an answer. Null: nothing to ask about, or it is being sent right now. */
export function useStanding(operationId: string | null, kind: "chat" | "command", on: (standing: OperationStanding) => void) {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const now = useOperations().find(item => item.operationId === operationId)?.state;
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    if (!operationId) return undefined;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const answer = await ask("operation.look", { spaceId, operationId, kind });
      if (!live) return;
      if (answer.ok && !leaving.has(operationId)) {
        if (answer.value.state === "refused") void ask("operation.dismiss", { spaceId, operationId });
        latest.current(answer.value);
        if (answer.value.state !== "pending") return;
      }
      timer = setTimeout(() => void look(), 3000);
    };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [spaceId, operationId, kind, now, online]);
}

/**
 * A button that changes something: what it says is kept before it goes, asked about while unknown, and once the service has taken it kept
 * until what is read shows it. `locked`: not to be pressed, for one of those or because the records are not read yet. `back` puts words
 * taken out of a box back there when they did not get through.
 */
export function usePress(key: string, shown: (said: string[]) => boolean, back: (said: string[]) => void = () => undefined) {
  const { id: spaceId } = useSpace();
  const [out, keep] = useKept(key), [taken, take] = useTaken(takenFor(key), shown);
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useNote(`${spaceId}:${key}`);
  useStanding(out && !busy ? out.operationId : null, "command", standing => {
    if (standing.state === "pending" || !out) return;
    if (standing.state === "applied") take(out);
    else { setTrouble(standing.state === "refused" ? refusalWords(standing.error) : notReceived); back(out.said); }
    keep(null);
  });
  const locked = busy || out !== null || taken !== null;
  /** `written`: called once it is written down, to take the words out of their box. */
  const press = async (said: string[], send: (operationId: string) => Promise<Reply<CommandOutcome>>, written: () => void = () => undefined) => {
    if (locked) return;
    setBusy(true); setTrouble(null);
    await keptThenSent(said, record => { keep(record); written(); }, async operationId => {
      const answer = await send(operationId);
      if (answer.ok && answer.value.status === "unconfirmed") return;
      if (answer.ok && answer.value.status === "applied") take({ operationId, said });
      else { setTrouble(refusalWords(answer.ok ? (answer.value as { error: { code: string; message: string } }).error : answer.error)); back(said); }
      keep(null);
    });
    setBusy(false);
  };
  return { out, taken, locked, busy, trouble, press };
}

/** Words said to an agent by a button. `key` (`sayKey`) names what is said; "told" only once the service has them. */
export function useSay(key: string, target: ChatTarget | null) {
  const { id: spaceId } = useSpace();
  const [kept, keep] = useKept(key), [taken, take] = useKept(takenFor(key));
  // Said before and asked to be said again: the record of it goes first, and these words go out once it has.
  const [anew, setAnew] = useState<{ key: string; words: string } | null>(null);
  // `unknown`: no word on whether it went, which is not the same as that it did not.
  const [wrong, setWrong] = useState<{ key: string; words: string; unknown?: true } | null>(null);
  // The answer was lost, and the client can send the very same operation once more.
  const [again, setAgain] = useState<string | null>(null);
  useStanding(kept && !going.has(kept.operationId) ? kept.operationId : null, "chat", standing => {
    setAgain(standing.state === "pending" && standing.again ? kept!.operationId : null);
    const fate = heard(key, kept, standing, keep, take);
    if (fate === "refused" && standing.state === "refused") setWrong({ key, words: refusalWords(standing.error) });
    else if (fate === "unsure") setWrong({ key, words: "发出去没有不清楚，到对话里看一眼", unknown: true });
  });
  const send = useCallback(async (words: string) => {
    if (!target) return;
    setWrong(null);
    const why = await sayOnce(key, words, kept, keep, operationId => ask("chat.send", { spaceId, target, content: words, operationId }));
    if (why) setWrong({ key, words: refusalWords(why) });
  }, [target, kept, key, keep, spaceId]);
  useEffect(() => {
    if (!anew || anew.key !== key || taken !== null || kept !== null) return;
    setAnew(null);
    void send(anew.words);
  }, [anew, key, taken, kept, send]);
  /** Nobody may have acted on it: the person says it once more. */
  const repeat = (words: string) => { sayAnew(key); take(null); setAnew({ key, words }); };
  // Said before this window was opened: the record of it says so.
  const state = taken ? "told" as const : taken === undefined ? "reading" as const : sayState(key, kept);
  const resend = !kept || again !== kept.operationId ? null : async () => {
    setAgain(null); setWrong(null);
    const answer = await ask("chat.retry", { spaceId, operationId: kept.operationId });
    // Taken by the client: from here on it is heard of like words it took the first time.
    if (answer.ok) keep({ operationId: kept.operationId, said: [kept.said[0]!, "handed"] });
    else setWrong({ key, words: refusalWords(answer.error) });
  };
  return { state, trouble: wrong?.key === key ? wrong.words : null, unknown: wrong?.key === key && wrong.unknown, send, resend, repeat: repeat };
}

/** Operations being taken back from the chat: nothing that hears of them is to believe it meanwhile, for gone from the outbox reads as got there. */
const leaving = new Set<string>();
/** `take` takes it back, or says it anew, from the chat; what waited to hear of that operation is then let go, and claims nothing. */
export async function takingBack(spaceId: string, operationId: string, take: () => Promise<boolean>): Promise<void> {
  leaving.add(operationId);
  try {
    if (!await take()) return;
    for (const prefix of [askSayKey(""), aboutSentPrefix, "task-say:", taskTakenPrefix]) {
      const found = await ask("draft.under", { spaceId, prefix });
      for (const { key, text } of found.ok ? found.value.drafts : []) if (readKept(text)?.operationId === operationId) writeDraft(spaceId, key, "");
    }
  } finally { leaving.delete(operationId); }
}

/** Who shows what did not get through, to be told when that list changes. */
const lostWatchers = new Set<() => void>();
const lostChanged = () => { for (const each of lostWatchers) each(); };
const takenWatchers = new Set<() => void>();
const takenChanged = () => { for (const each of takenWatchers) each(); };

export interface Taken { key: string; said: string[] }
/** What the service has taken and no page has seen read back, by Task; and how to let one record go. */
export function useTakenRecords(): [tasks: Array<[taskId: string, records: Taken[]]>, clear: (key: string) => void] {
  const { id: spaceId } = useSpace();
  const [tasks, setTasks] = useState<Array<[string, Taken[]]>>([]);
  useEffect(() => {
    let live = true;
    const look = () => void ask("draft.under", { spaceId, prefix: taskTakenPrefix }).then(reply => {
      if (!live || !reply.ok) return;
      const by = new Map<string, Taken[]>();
      for (const { key, text } of reply.value.drafts) {
        const kept = readKept(text), taskId = key.split(":")[1];
        if (kept && taskId) by.set(taskId, [...by.get(taskId) ?? [], { key, said: kept.said }]);
      }
      setTasks([...by]);
    });
    takenWatchers.add(look);
    look();
    return () => { live = false; takenWatchers.delete(look); };
  }, [spaceId]);
  return [tasks, useCallback((key: string) => void ask("draft.write", { spaceId, key, text: "" }).then(takenChanged), [spaceId])];
}
/** Written down to be told; false: it could not be, and what it is about must be kept. */
export async function tellLost(spaceId: string, about: string, lost: Lost): Promise<boolean> {
  const written = await ask("draft.write", { spaceId, key: lostKey(about).slice(0, 200), text: JSON.stringify(lost) });
  if (written.ok) lostChanged();
  return written.ok;
}

/**
 * Words left with a question that nothing asks any more, so that no card comes back for them: in its boxes, dropped when they are the answer
 * that closed it, else told; sent from it, let go once the service has them, else told. A question of a running Turn is in no list of closed
 * ones: it is over when it is no longer among those that wait.
 */
export function useSettleAsks() {
  const { id: spaceId } = useSpace(), online = useLink().state === "online", read = useResource("decisions");
  const operations = useOperations().map(item => `${item.operationId} ${item.state}`).join();
  const [minute, setMinute] = useState(Date.now);
  useEffect(() => everyMinute(setMinute), []);
  const waiting = read.data && read.freshness === "current" ? stillWaiting(read.data, new Date(minute)) : null;
  const now = waiting ? JSON.stringify({
    open: [...waiting.items, ...waiting.sessionQuestions ?? []].map(item => item.id),
    closed: (waiting.recentlyAnswered ?? []).map(item => [item.id, item.answer]),
    late: [...waiting.recentlyExpired ?? [], ...read.data!.items.filter(item => !waiting.items.includes(item))].map(item => item.id),
  }) : undefined;
  useEffect(() => {
    if (now === undefined || !online) return undefined;
    let live = true;
    const at = JSON.parse(now) as { open: string[]; closed: Array<[string, string | null]>; late: string[] };
    const open = new Set(at.open), answers = new Map(at.closed), late = new Set(at.late);
    void (async () => {
      // Answers in one's own words that went out, first: what got there is no word left unsent, and what is still on its way is waited for.
      const out = await ask("draft.under", { spaceId, prefix: askSentPrefix });
      const delivered = new Set<string>(), onTheWay = new Set<string>(), settled: string[] = [];
      for (const { key, text } of out.ok ? out.value.drafts : []) {
        const kept = readKept(text), id = askOfSent(key);
        if (!live || !kept || open.has(id)) continue;
        const answer = await ask("operation.look", { spaceId, operationId: kept.operationId, kind: "command" });
        if (!live || !answer.ok || answer.value.state === "pending") { onTheWay.add(id); continue; }
        if (answer.value.state === "applied") for (let n = 0; n < kept.said.length; n += 2) delivered.add(JSON.stringify([kept.said[n], kept.said[n + 1]]));
        if (answer.value.state === "refused") void ask("operation.dismiss", { spaceId, operationId: kept.operationId });
        settled.push(key);
      }
      const typed = await ask("draft.under", { spaceId, prefix: "ask:" });
      for (const { key, text } of typed.ok ? typed.value.drafts : []) {
        const id = key.split(":")[1]!;
        if (!live || open.has(id) || onTheWay.has(id)) continue;
        if (delivered.has(JSON.stringify([key, text.trim()]))) { writeDraft(spaceId, key, ""); continue; }
        const line = `一个问题上写了一半的话没发出去：${answers.has(id) ? "它已经定了" : late.has(id) ? "它过了时间" : "它现在不问了"}`;
        if (text.trim() !== answers.get(id) && !await tellLost(spaceId, key, { line, words: text })) continue;
        // Only what was kept is cleared, not what was written while it was being kept.
        if (await draftText(spaceId, key) === text) writeDraft(spaceId, key, "");
      }
      if (live) for (const key of settled) writeDraft(spaceId, key, "");
      const sent = await ask("draft.under", { spaceId, prefix: askSayKey("") });
      for (const { key, text } of sent.ok ? sent.value.drafts : []) {
        const kept = readKept(text);
        // A card on screen hears for itself.
        if (!live || !kept || going.has(kept.operationId) || DraftBox.shown(spaceId, key)) continue;
        const answer = await ask("operation.look", { spaceId, operationId: kept.operationId, kind: "chat" });
        if (!live || !answer.ok || answer.value.state === "pending" || leaving.has(kept.operationId)) continue;
        const fate = fateOfWords(answer.value, kept.said[1] === "handed");
        if (fate !== "said") {
          // While the question stands, its card says so and takes the words back.
          if (open.has(key.slice(askSayKey("").length))) continue;
          const line = fate === "refused" ? "一个问题上跟它说的话没发出去" : `一个问题上跟它说的话，${unsureWords}，到对话里看一眼`;
          if (!await tellLost(spaceId, key, { line, words: kept.said[0]! })) continue;
        }
        else writeNote(askSaidNote(spaceId, key.slice(askSayKey("").length)), "说给它了");
        writeDraft(spaceId, key, "");
        if (answer.value.state === "refused") void ask("operation.dismiss", { spaceId, operationId: kept.operationId });
      }
    })();
    return () => { live = false; };
  }, [spaceId, online, now, operations]);
}

/** What did not get through and has not been seen yet; `seen` lets one go. */
export function useLost(): [Array<Lost & { key: string }>, seen: (key: string) => void] {
  const { id: spaceId } = useSpace(), [items, setItems] = useState<Array<Lost & { key: string }>>([]);
  useEffect(() => {
    let live = true;
    const look = () => void ask("draft.under", { spaceId, prefix: lostKey("") }).then(reply => {
      if (live && reply.ok) setItems(reply.value.drafts.flatMap(({ key, text }) => { const lost = readLost(text); return lost ? [{ key, ...lost }] : []; }));
    });
    lostWatchers.add(look);
    look();
    return () => { live = false; lostWatchers.delete(look); };
  }, [spaceId]);
  return [items, useCallback((key: string) => void ask("draft.write", { spaceId, key, text: "" }).then(lostChanged), [spaceId])];
}

/**
 * Clears the records no page will come back for, once it is known what became of them. What did not get through is first written down as
 * that, and told until the person has seen it. Undefined: somewhere else does it now.
 */
export function useSettleKept(page: PageUp | undefined) {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const operations = useOperations().map(item => `${item.operationId} ${item.state}`).join();
  const up = page === undefined ? undefined : JSON.stringify(page);
  useEffect(() => {
    if (up === undefined || !online) return undefined;
    let live = true;
    const at = JSON.parse(up) as PageUp;
    // Through the box on screen when there is one, so that it shows what is written.
    const read = async (key: string) => {
      const shown = DraftBox.shown(spaceId, key)?.kept();
      if (shown !== undefined) return shown;
      const reply = await ask("draft.read", { spaceId, key });
      return reply.ok ? reply.value.text : null;
    };
    /** `clear` lets the record go: only once what has to be told of it is written down. */
    const settle = async (sent: Sent, kept: Kept, standing: OperationStanding, clear: () => unknown) => {
      const lost = at && lostOf(sent, at.title, kept, standing);
      if (lost && !await tellLost(spaceId, kept.operationId, lost)) return;
      await clear();
      if (standing.state === "refused") void ask("operation.dismiss", { spaceId, operationId: kept.operationId });
    };
    void (async () => {
      const found = await ask("draft.under", { spaceId, prefix: "task-" });
      for (const { key, text } of found.ok ? found.value.drafts : []) {
        const kept = readKept(text);
        if (!live || !kept) continue;
        // What was waited for to be read back is over with its delivery or revision.
        if (key.startsWith(taskTakenPrefix)) {
          const [, taskId, of] = key.split(":");
          if (at && at.taskId === taskId && !at.now.includes(of!) && at.words !== of) writeDraft(spaceId, key, "");
          continue;
        }
        const say = key.startsWith("task-say:");
        const answer = await ask("operation.look", { spaceId, operationId: kept.operationId, kind: say ? "chat" : "command" });
        if (!live || !answer.ok || leaving.has(kept.operationId) || !finished(key, kept, answer.value, at)) continue;
        const what = say ? "say" : key.endsWith(":use") ? "use" : key.endsWith(":handoff") ? "handoff" : key.endsWith(":close") ? "close" : "opinion";
        const through = say ? fateOfWords(answer.value, kept.said[1] === "handed") === "said" : answer.value.state === "applied";
        await settle(what, kept, answer.value, () => { if (through) writeDraft(spaceId, takenFor(key), text); writeDraft(spaceId, key, ""); takenChanged(); });
      }
      // The verdict on a delivery is kept with the marks it was made from, not as a record of its own.
      if (!at || !live) return;
      const key = taskCheckKey(at.taskId), current = at.now.join(":").toLowerCase();
      for (const { part, words } of partsSent(await read(key) ?? "")) {
        const kept = readKept(words);
        if (!live || !kept || part === current) continue;
        const answer = await ask("operation.look", { spaceId, operationId: kept.operationId, kind: "command" });
        if (!live || !answer.ok || answer.value.state === "pending") continue;
        await settle("check", kept, answer.value, async () => { const text = await read(key); if (text !== null) writeDraft(spaceId, key, withoutPart(text, part)); });
      }
    })();
    return () => { live = false; };
  }, [spaceId, online, operations, up]);
}
