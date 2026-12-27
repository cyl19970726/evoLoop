// What this browser keeps by a name till it is taken away again. It is on the disk as soon as that is answered: of `localStorage` the last seconds are gone
// when the browser itself is killed, and what stands there then is an older state that passes for the last one.

const LEFT = "left";
/** @type {IDBDatabase | null} */ let all = null;
/** Before anything else, once: from then on what is put here is on its way at once, also from a page that is just going. */
export async function openShelf() {
  all ??= await new Promise((done, fail) => {
    const ask = indexedDB.open("canvas-waits", 1);
    ask.onupgradeneeded = () => void ask.result.createObjectStore(LEFT);
    ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error);
    // The page is not to stand still for it.
    setTimeout(() => fail(new Error("no answer")), 3000);
  });
}
/** @template T @param {(left: IDBObjectStore) => IDBRequest<T>} work @returns {Promise<T>} */
const go = work => new Promise((done, fail) => {
  if (!all) throw new Error("not open");
  const one = all.transaction(LEFT, "readwrite", { durability: "strict" }), made = work(one.objectStore(LEFT));
  one.oncomplete = () => done(made.result); one.onabort = () => fail(one.error);
  one.commit();
});
/** One after the other, in the order they were asked for. @param {string} name @param {any} what */
export const keep = (name, what) => go(left => left.put(what, name));
export const drop = (/** @type {string} */ name) => go(left => left.delete(name));
export const look = (/** @type {string} */ name) => go(left => left.get(name));
/** @param {string} start @returns {Promise<string[]>} */
export const names = async start => (await go(left => left.getAllKeys())).map(String).filter(name => name.startsWith(start));
