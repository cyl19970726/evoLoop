/**
 * The one keeper of words typed and not sent (`./why-gone` says when their box is gone). It is there whatever page is up, and after the app is
 * opened again: it reads each Task that has such words, and moves those of a box that is gone to the foot of the window.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { withMark, wordsIn } from "../../../shared/task-check";
import { draftText, writeDraft } from "../../data/draft";
import { ask, useLink, useOperations, useResource, useSpace } from "../../data/hooks";
import { notThere } from "../trust";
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

/** A box that had words kept when the drafts were listed, and the draft they are in. The words are read when they are needed: more may be typed. */
interface Item { draft: string; box: Typed; screen: string }

/** The words a draft holds for this box; empty: none. */
function wordsFor(text: string, box: Typed): string {
  if (box.box !== "check") return text.trim() ? text : "";
  return wordsIn(text).find(each => each.deliveryId === box.delivery && each.taskRevisionId === box.revision && each.place === box.place)?.words ?? "";
}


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
        if (what === "use" || what === "opinion") add(taskId, { draft: key, box: { box: what, delivery: of }, screen: key.toLowerCase() });
        else if (what === "handoff-return" || what === "handoff-result") add(taskId, { draft: key, box: { box: what, revision: of }, screen: key.toLowerCase() });
      }
      for (const { key, text } of checks.value.drafts) {
        const taskId = key.slice("check:".length);
        for (const { deliveryId, taskRevisionId, place } of wordsIn(text))
          add(taskId, { draft: key, box: { box: "check", delivery: deliveryId, revision: taskRevisionId, place }, screen: placeKey(taskId, deliveryId, taskRevisionId, place).toLowerCase() });
      }
      setTasks([...by]);
    });
    return () => { live = false; };
  }, [spaceId, shown, operations, at]);
  return <>{tasks.map(([taskId, items]) => <Judged key={taskId} taskId={taskId} items={items} />)}</>;
}

function Judged({ taskId, items }: { taskId: string; items: Item[] }) {
  const { id: spaceId, actorId: me } = useSpace(), online = useLink().state === "online", shown = useTurn();
  const read = useResource("task", taskId), history = useResource("taskRevisions", taskId), members = useResource("team").data?.members;
  const detail = read.data, gone = notThere(read);
  // Empty: it cannot be read, and the words are not held back for it.
  const revisions = history.freshness === "current" ? history.data?.map(item => item.revision) ?? null : history.freshness === "failed" ? none : null;
  useEffect(() => {
    // Only the service's latest says that a box is gone.
    if (!online || !gone && (!detail || read.freshness !== "current")) return undefined;
    let live = true;
    const name = (id: string) => members?.find(member => member.roleId === id || member.sessionIds.includes(id))?.name ?? id.replace(/^(?:role|agent)-/, "");
    const lost = new Map<string, Array<Item & { why: string }>>();
    for (const item of items) {
      if (up.has(item.screen)) continue;
      const why = gone ? "这件任务现在看不到了" : whyGone(item.box, detail!, me, revisions, name);
      // One note for the places of one delivery that went for one reason.
      const about = item.box.box === "check" ? `${item.draft}:${item.box.delivery}:${why}` : item.draft;
      if (why) lost.set(about, [...lost.get(about) ?? [], { ...item, why }]);
    }
    if (!lost.size) return undefined;
    const title = detail?.task.title;
    void (async () => {
      for (const [about, found] of lost) {
        const { draft, why } = found[0]!;
        const text = await draftText(spaceId, draft);
        const held = found.flatMap(item => { const words = wordsFor(text, item.box); return words ? [{ ...item, words }] : []; });
        // Gone meanwhile: another pass told it, or it was sent.
        if (!live || !held.length) continue;
        const words = held.map(item => item.box.box === "check" && item.box.place ? `第 ${item.box.place} 处：${item.words}` : item.words).join("\n");
        // By the words too: a box that comes back and goes again does not write over what has not been seen.
        const mark = [...words].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) | 0, 0);
        if (!await tellLost(spaceId, `${mark}:${about}`, { line: `任务${title ? `“${title}”` : ""}上写了一半的话没发出去：${why}`, words })) continue;
        // Only what was kept is cleared: not what was written while it was being kept, and nothing of a box that is back on screen.
        const now = await draftText(spaceId, draft);
        const kept = held.filter(item => !up.has(item.screen) && wordsFor(now, item.box) === item.words);
        if (!kept.length) continue;
        writeDraft(spaceId, draft, kept.reduce((left, item) => item.box.box === "check"
          ? withMark(left, { taskId, deliveryId: item.box.delivery, taskRevisionId: item.box.revision }, String(item.box.place), null) : "", now));
      }
    })();
    return () => { live = false; };
  }, [spaceId, taskId, me, online, shown, items, detail, gone, read.freshness, revisions, members]);
  return null;
}
