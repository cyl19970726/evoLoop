/**
 * The one keeper of words typed and not sent (`./why-gone` says when their box is gone). It is there whatever page is up, and after the app is
 * opened again: it reads each Task that has such words, and moves those of a box that is gone to the foot of the window.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { withMark, wordsIn } from "../../../shared/task-check";
import { nameOf } from "../../../shared/team";
import { draftText, writeDraft } from "../../data/draft";
import { ask, useLink, useOperations, useResource, useSpace } from "../../data/hooks";
import { notThere } from "../trust";
import { lostKey, readLost, toldTogether } from "./kept";
import { tellLost } from "./send";
import { whyGone, type Typed } from "./why-gone";

/** The boxes that are on screen: words are never taken from under a person's hand, whatever the Task reads by then. */
const up = new Map<string, number>(), watchers = new Set<() => void>();
let turn = 0;
const changed = () => { turn++; for (const each of watchers) each(); };
const watch = (each: () => void) => { watchers.add(each); return () => { watchers.delete(each); }; };
const useTurn = () => useSyncExternalStore(watch, () => turn);

/** Says which boxes a component is showing, by `words` key or by `placeKey`. */
export function useOnScreen(keys: readonly string[]): void {
  const all = keys.join("\n").toLowerCase();
  useEffect(() => {
    if (!all) return undefined;
    const mine = all.split("\n");
    for (const key of mine) up.set(key, (up.get(key) ?? 0) + 1);
    changed();
    return () => {
      for (const key of mine) if (up.get(key) === 1) up.delete(key); else up.set(key, up.get(key)! - 1);
      changed();
    };
  }, [all]);
}
/** A place of the verdict, whose words are kept among the marks of one delivery and revision. */
export const placeKey = (taskId: string, deliveryId: string, revisionId: string, place: number) => `check:${taskId}:${deliveryId}:${revisionId}:${place}`;

/**
 * A draft that had words kept when the drafts were listed, and what they were typed into. A verdict's places are one: whatever is written of the
 * places of one delivery and wording is one draft and is told in one note. The words are read when they are needed: more may be typed.
 */
interface Item { draft: string; of: Exclude<Typed, { box: "check" }> | { box: "check"; delivery: string; revision: string } }

/** The boxes of this draft that hold words now, each with the name it is on screen by. */
function heldIn(taskId: string, text: string, { draft, of }: Item): Array<{ box: Typed; screen: string; words: string }> {
  if (of.box !== "check") return text.trim() ? [{ box: of, screen: draft.toLowerCase(), words: text }] : [];
  return wordsIn(text).filter(each => each.deliveryId === of.delivery && each.taskRevisionId === of.revision)
    .map(each => ({ box: { ...of, place: each.place }, screen: placeKey(taskId, of.delivery, of.revision, each.place).toLowerCase(), words: each.words }));
}

/** One telling at a time: each reads the draft and the note as the one before it left them. */
let telling: Promise<unknown> = Promise.resolve();

const none: never[] = [];

/** `at`: the page that is up, for words written back while no box was there to show them. */
export function TypedKeeper({ at }: { at: string }) {
  const { id: spaceId } = useSpace(), shown = useTurn();
  const operations = useOperations().map(item => `${item.operationId} ${item.state}`).join();
  const [tasks, setTasks] = useState<Array<[taskId: string, items: Item[]]>>([]);
  useEffect(() => {
    let live = true;
    void Promise.all([ask("draft.under", { spaceId, prefix: "words:" }), ask("draft.under", { spaceId, prefix: "check:" })]).then(([typed, checks]) => {
      if (!live || !typed.ok || !checks.ok) return;
      const by = new Map<string, Item[]>();
      const add = (taskId: string, item: Item) => by.set(taskId, [...by.get(taskId) ?? [], item]);
      for (const { key, text } of typed.value.drafts) {
        const [, taskId, of, what] = key.split(":");
        if (!taskId || of === undefined || !text.trim()) continue;
        if (what === "use" || what === "opinion") add(taskId, { draft: key, of: { box: what, delivery: of } });
        else if (what === "handoff-return" || what === "handoff-result") add(taskId, { draft: key, of: { box: what, revision: of } });
      }
      for (const { key, text } of checks.value.drafts) {
        const taskId = key.slice("check:".length);
        for (const of of new Map(wordsIn(text).map(each => [`${each.deliveryId}:${each.taskRevisionId}`, { delivery: each.deliveryId, revision: each.taskRevisionId }])).values())
          add(taskId, { draft: key, of: { box: "check", ...of } });
      }
      setTasks([...by]);
    });
    return () => { live = false; };
  }, [spaceId, shown, operations, at]);
  return <>{tasks.map(([taskId, items]) => <Judged key={taskId} taskId={taskId} items={items} />)}</>;
}

function Judged({ taskId, items }: { taskId: string; items: Item[] }) {
  const { id: spaceId, actorId: me } = useSpace(), online = useLink().state === "online", shown = useTurn();
  const read = useResource("task", taskId), history = useResource("taskRevisions", taskId), members = useResource("team").data?.members, file = useResource("teamFile").data;
  const detail = read.data, gone = notThere(read);
  // Empty: it cannot be read, and the words are not held back for it.
  const revisions = history.freshness === "current" ? history.data?.map(item => item.revision) ?? null : history.freshness === "failed" ? none : null;
  useEffect(() => {
    // Only the service's latest says that a box is gone.
    if (!online || !gone && (!detail || read.freshness !== "current")) return undefined;
    let live = true;
    const name = (id: string) => nameOf(id, members ?? [], file) ?? id.replace(/^(?:role|agent)-/, "");
    const why = (box: Typed) => gone ? "这件任务现在看不到了" : whyGone(box, detail!, me, revisions, name);
    const title = detail?.task.title;
    const tell = async (item: Item) => {
      const { draft, of } = item;
      if (!live) return;
      const text = await draftText(spaceId, draft);
      // Gone meanwhile: another pass told it, or it was sent. Under the person's hand, or where nothing says it is gone, it stays.
      const lost = heldIn(taskId, text, item).flatMap(held => { const reason = up.has(held.screen) ? null : why(held.box); return reason ? [{ ...held, reason }] : []; });
      if (!live || !lost.length) return;
      const about = of.box === "check" ? `check:${taskId}:${of.delivery}:${of.revision}` : draft;
      const before = await ask("draft.read", { spaceId, key: lostKey(about).slice(0, 200) });
      if (!before.ok) return;
      const note = toldTogether(readLost(before.value.text), `任务${title ? `“${title}”` : ""}上写了一半的话没发出去：${[...new Set(lost.map(each => each.reason))].join("；")}`,
        lost.map(each => [each.box.box === "check" ? each.box.place : 0, each.words]));
      if (!await tellLost(spaceId, about, note)) return;
      // Only what was kept is cleared: not what was written while it was being kept, and nothing of a box that is back on screen.
      const now = await draftText(spaceId, draft);
      const held = heldIn(taskId, now, item);
      const kept = lost.filter(each => !up.has(each.screen) && held.some(it => it.screen === each.screen && it.words === each.words));
      if (!kept.length) return;
      writeDraft(spaceId, draft, kept.reduce((left, { box }) => box.box === "check"
        ? withMark(left, { taskId, deliveryId: box.delivery, taskRevisionId: box.revision }, String(box.place), null) : "", now));
    };
    for (const item of items) telling = telling.then(() => tell(item)).catch(() => undefined);
    return () => { live = false; };
  }, [spaceId, taskId, me, online, shown, items, detail, gone, read.freshness, revisions, members, file]);
  return null;
}
