// 按词找 (docs/architecture/group-assistant-harness.md §5.5): what was said in the groups with one word in it, over every group whose Session the reader may
// read. Everything is covered before the word is looked for, so a password cannot be asked after either.
import type { GroupFindAsked, GroupFindTold, GroupWords } from "@evoloop/adapter-postgres/group-find";
import { askAfter, COVER, maskAmong, TELLS, toldIn } from "@evoloop/trace-files/mask";

export const FIND_DAYS = 30;
/** Each page looks through all of the time again, so there are two: one that is nearly always enough, and all that is read at most. */
const PAGES = [200, 1800], AT_A_TIME = 50, AROUND = 150;
/** The observer keeps this much of a message (`recordIncoming`), cut before anything was covered. */
const KEPT = 1000;

export const MAY_BE_COVERED = "有的单号、型号、套餐名可能被当成密码遮掉了，显示不出来，按它也搜不到：这一条或前后几条里提到邮箱、账号、密码的，或者大写、小写、数字混着写的，容易这样。用 group order 登记过的单号一般不会被遮。没搜到不等于没有。";
export const NOT_ALL_READ = "有这个词的太多，只看了最近的一部分。要看更早的，把 until 往前挪，或者换个更准的词。";
export const notHere = (days: number, unkept: number): string => `群里来的话，只有配了负责人的群才存，存 ${days} 天，每条存前 ${KEPT} 字${unkept ? `；这次找的群里有 ${unkept} 个没存` : ""}。群助手绕过发送闸直接发的，这里也没有。`;

/** What the project's groupHarness entry says of this: who may look, how long the groups' messages are kept, and who in a group is written down with a name. */
export interface FindSettings { readers: readonly string[]; days: number; groups: ReadonlyArray<{ groupId: string; owners: ReadonlyArray<{ senderId: string; label: string }> }> }
export interface FoundGroupWords extends Omit<GroupWords, "sender" | "place" | "text"> { by: string; text: string }
/** `next`: where to go on, when there is more. */
export interface FoundWords { groups: number; items: FoundGroupWords[]; more: boolean; next: string | null; notes: string[] }
export interface FindStore {
  sessions(filter: { since: string; until: string }): Promise<Array<{ groupId: string; sessionId: string }>>;
  holding(filter: { word: string; sessionIds: readonly string[]; groupId?: string | undefined; since: string; until: string; place?: string | undefined; limit: number }): Promise<GroupWords[]>;
  around(words: readonly GroupWords[]): Promise<Array<{ before: string[]; after: string[] }>>;
  saying(asked: ReadonlyArray<{ groupId: string; piece: string }>, telling: string): Promise<Array<{ groupId: string; text: string }>>;
  orderRefs(groupIds: readonly string[]): Promise<string[]>;
  asked(line: GroupFindAsked): Promise<string>;
  told(line: GroupFindTold): Promise<void>;
}

/** The words around the first place, cut only after covering, and never through a sign of two halves. */
function cutAround(text: string, at: number, length: number): string {
  let from = Math.max(0, at - AROUND), to = Math.min(text.length, at + length + AROUND);
  if (/[\udc00-\udfff]/.test(text[from] ?? "")) from++;
  if (/[\ud800-\udbff]/.test(text[to - 1] ?? "")) to--;
  return `${from ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`;
}
/** Of a message the observer cut, the last run of signs may be half a key, and half a key looks like none. */
const whole = ({ from, text }: GroupWords): string => from === "group" && Array.from(text).length >= KEPT ? text.replace(/[\x21-\x7e]+$/, "…") : text;

const COVERS = "\ue000".repeat(COVER.length);
/** Where the word stands in what is shown; the sign for what is covered is no word anybody said. */
const placeOf = (shown: string, sought: string): number => shown.replaceAll(COVER, COVERS).toLowerCase().indexOf(sought);

/**
 * `mayRead` is asked of every Session first; one it refuses is neither listed nor counted. That something was found and then covered is not told, not even
 * that there was too much of it to read: it would answer whether a guessed password is there. So what is noted goes by the word that was asked and by what is
 * shown. What stands around a message, and where else in its group a word of it is told as a password, is looked up whatever time was asked for;
 * which numbers are orders, in every group the reader may read.
 * Who asks for what is written down before anything is looked for, and how much there was before anything is given out; without that nothing is.
 */
export async function findWords(store: FindStore, mayRead: (sessionIds: string[]) => Promise<ReadonlySet<string>>, settings: Omit<FindSettings, "readers">,
  query: { actorId: string; now(): string; word: string; groupId?: string | undefined; since: string; until: string; after?: string | undefined; limit: number }): Promise<FoundWords> {
  const { word, groupId, since, until, limit } = query, sought = word.toLowerCase();
  const all = await store.sessions({ since, until }), readable = await mayRead([...new Set(all.map(one => one.sessionId))]);
  const mine = all.filter(one => readable.has(one.sessionId)), open = mine.filter(one => !groupId || one.groupId === groupId), sessionIds = [...new Set(open.map(one => one.sessionId))], groups = [...new Set(open.map(one => one.groupId))];
  const kept = new Map(settings.groups.filter(group => group.owners.length).map(group => [group.groupId, group.owners]));
  const asked = await store.asked({ actorId: query.actorId, at: query.now(), word: maskAmong(word, {}), since, until, searched: groups });
  const orders = new Set((sessionIds.length ? await store.orderRefs([...new Set(mine.map(one => one.groupId))]) : []).map(ref => ref.replace(/^#/, ""))), items: FoundGroupWords[] = [];
  const told = new Map(groups.map(group => [group, toldIn([])])), askedAfter = new Set<string>(), others = () => new Promise(done => setImmediate(done));
  let more = false, notAll = false, covered = false, place = query.after, next: string | null = null;
  for (const size of sessionIds.length ? PAGES : []) {
    const page = await store.holding({ word, sessionIds, groupId, since, until, place, limit: size });
    for (let from = 0; from < page.length && !more; from += AT_A_TIME) {
      // Covering takes the service's one thread: others get their turn.
      if (from) await others();
      // What does not hold the word when it is covered by itself does not hold it among others either.
      const likely = page.slice(from, from + AT_A_TIME).filter(one => placeOf(maskAmong(whole(one), {}, orders), sought) >= 0), near = likely.length ? await store.around(likely) : [];
      const pieces = likely.flatMap(one => askAfter(one.text).map(piece => ({ groupId: one.groupId, piece }))).filter(({ groupId, piece }) => { const key = `${groupId} ${piece}`; return !askedAfter.has(key) && askedAfter.add(key); });
      const telling = pieces.length ? await store.saying(pieces, TELLS) : [];
      for (let n = 0; n < telling.length; n += AT_A_TIME) { if (n) await others(); for (const { groupId, text } of telling.slice(n, n + AT_A_TIME)) toldIn([text], told.get(groupId)); }
      for (const [n, one] of likely.entries()) {
        const shown = maskAmong(whole(one), near[n]!, orders, told.get(one.groupId)), at = placeOf(shown, sought);
        if (at < 0) continue;
        if (items.length === limit) { more = true; break; }
        const { sender, place: shownAt, text: _, ...rest } = one;
        next = shownAt; covered ||= shown.includes(COVER);
        items.push({ ...rest, by: one.from === "assistant" ? "群助手" : kept.get(one.groupId)?.find(owner => owner.senderId === sender)?.label ?? "群里的人", text: cutAround(shown, at, word.length) });
      }
    }
    if (more || page.length < size) break;
    place = page.at(-1)!.place; notAll = size === PAGES.at(-1);
  }
  notAll &&= items.length > 0;
  if (!more) next = null;
  more ||= notAll;
  const found = groups.map(group => ({ groupId: group, items: items.filter(item => item.groupId === group).length })).filter(one => one.items);
  await store.told({ actorId: query.actorId, at: query.now(), asked, found, more });
  return { groups: groups.length, items, more, next,
    notes: [...notAll ? [NOT_ALL_READ] : [], ...(!items.length || /\d/.test(word) || covered ? [MAY_BE_COVERED] : []), notHere(settings.days, groups.filter(group => !kept.has(group)).length)] };
}
