// 按词找群助手发的话 (docs/architecture/group-assistant-harness.md §5.5): what the group assistants sent, or tried to send, with one word in it, over every
// group whose Session the reader may read. Everything is masked before the word is looked for, so a covered password cannot be asked after either.
import type { OutboundHolding } from "@evoloop/adapter-postgres/group-harness";
import { COVER, mask, maskKeeping, type Masked } from "@evoloop/trace-files/mask";

export const FIND_DAYS = 30;
/** Each page looks through all of the time again, so there are two: one that is nearly always enough, and all that is read at most. */
const PAGES = [200, 1800], AT_A_TIME = 100, AROUND = 150;

export const NOT_HERE = "群里来的话这里找不到。只有群助手经发送闸要发的话，绕过发送闸直接发的也不在里面。";
export const MAY_BE_COVERED = "有的单号可能被当成密码遮掉了，显示不出来，按它也搜不到：跟邮箱、账号、密码写在一起的容易这样，登记成单子的好一些。没搜到不等于没有。";
export const NOT_ALL_READ = "有这个词的太多，只看了最近的一部分。把时间缩短，或者换个更准的词。";

export interface FoundOutbound extends Omit<OutboundHolding, "text" | "place"> { text: string }
export interface FoundWords { groups: number; items: FoundOutbound[]; more: boolean; notes: string[] }
export interface FindStore {
  senders(filter: { groupId?: string | undefined; since: string; until: string }): Promise<Array<{ groupId: string; sessionId: string }>>;
  holding(filter: { word: string; sessionIds: readonly string[]; groupId?: string | undefined; since: string; until: string; place?: string | undefined; limit: number }): Promise<OutboundHolding[]>;
  orderRefs(sessionIds: readonly string[]): Promise<string[]>;
}

/** The words around the first place, cut only after covering, and never through a sign of two halves. */
function around(text: Masked, at: number, length: number): string {
  let from = Math.max(0, at - AROUND), to = Math.min(text.length, at + length + AROUND);
  if (/[\udc00-\udfff]/.test(text[from] ?? "")) from++;
  if (/[\ud800-\udbff]/.test(text[to - 1] ?? "")) to--;
  return `${from ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`;
}

/**
 * `mayRead` is asked of every Session first; one it refuses is neither listed nor counted. That something was found and then covered is not told: it would
 * answer whether a guessed password is there. So what says that numbers may be covered goes by the word that was asked and by what is shown.
 */
export async function findOutbound(store: FindStore, mayRead: (sessionIds: string[]) => Promise<ReadonlySet<string>>,
  query: { word: string; groupId?: string | undefined; since: string; until: string; limit: number }): Promise<FoundWords> {
  const { word, groupId, since, until, limit } = query, sought = word.toLowerCase();
  const senders = await store.senders({ groupId, since, until }), readable = await mayRead([...new Set(senders.map(one => one.sessionId))]);
  const open = senders.filter(one => readable.has(one.sessionId)), sessionIds = [...new Set(open.map(one => one.sessionId))];
  const items: FoundOutbound[] = []; let more = false, notAll = false, place: string | undefined, orders: ReadonlySet<string> | undefined;
  for (const size of sessionIds.length ? PAGES : []) {
    const page = await store.holding({ word, sessionIds, groupId, since, until, place, limit: size });
    for (const [n, { text, place: _, ...one }] of page.entries()) {
      if (n && n % AT_A_TIME === 0) await new Promise(done => setImmediate(done)); // Covering takes the service's one thread: others get their turn.
      let shown = mask(text);
      if (shown.includes(COVER)) shown = maskKeeping(text, orders ??= new Set(await store.orderRefs(sessionIds)));
      const at = shown.toLowerCase().indexOf(sought);
      if (at < 0) continue;
      if (items.length === limit) { more = true; break; }
      items.push({ ...one, text: around(shown, at, word.length) });
    }
    if (more || page.length < size) break;
    place = page.at(-1)!.place; notAll = size === PAGES.at(-1);
  }
  return { groups: new Set(open.map(one => one.groupId)).size, items, more: more || notAll,
    notes: [...notAll ? [NOT_ALL_READ] : [], ...(/\d/.test(word) || items.some(item => item.text.includes(COVER)) ? [MAY_BE_COVERED] : []), NOT_HERE] };
}
