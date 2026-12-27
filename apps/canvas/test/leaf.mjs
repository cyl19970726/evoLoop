// The page's own way of saving, without a browser: its store as it is, on the real service, with the little it needs of a page put there. What is said at
// the bottom of the page can be read; how often it saves is counted; an answer can be held back, and
// something can be done as a save goes out, or keep it from going (`sending`).
const real = globalThis.fetch;
/** @type {any} */ let now = null;
const made = () => {
  const el = /** @type {any} */ ({ dataset: {}, style: {}, className: "", textContent: "", children: [], isConnected: false, setAttribute() {}, addEventListener(kind, work) { this[`on${kind}`] = work; } });
  el.append = (...all) => { for (const one of all) if (typeof one === "string") el.textContent += one; else { one.remove(); one.parent = el; one.isConnected = true; el.children.push(one); } };
  el.remove = () => { el.parent?.children.splice(el.parent.children.indexOf(el), 1); el.parent = null; el.isConnected = false; };
  Object.defineProperty(el, "firstElementChild", { get: () => el.children[0] ?? null });
  return el;
};
Object.assign(globalThis, { window: globalThis, addEventListener() {}, location: { origin: "" }, document: { createElement: made, body: made(), activeElement: null } });
globalThis.fetch = async (path, given) => { const page = now; if (path === "/api/save") { page.saves++; await page.sending?.(); } const answer = await real(new URL(String(path), page.url), given); if (path === "/api/save") await page.held; return answer; };
// A word that stays at the bottom for minutes is not what a test waits for in the end.
const later = globalThis.setTimeout; let longest = 0;
globalThis.setTimeout = /** @type {any} */ ((work, ms, ...more) => { longest = Math.max(longest, ms ?? 0); const timer = later(work, ms, ...more); if (ms > 5000) timer.unref(); return timer; });
// What the browser keeps for all pages of one canvas, and which of them is still open: a name is held till the page that has it is gone.
/** @type {Map<string, any>} */ export const kept = new Map(); /** @type {Map<string, any>} */ const names = new Map();
/** What is asked of it is done in that order, a moment later, all of it or nothing. */
const left = () => {
  const one = /** @type {any} */ ({}), ask = work => { one.work = work; return one.made = /** @type {any} */ ({}); };
  one.objectStore = () => ({ get: key => ask(() => structuredClone(kept.get(key))), getAllKeys: () => ask(() => [...kept.keys()]), delete: key => ask(() => void kept.delete(key)),
    // A page that is gone writes no more.
    put: (what, key) => { const own = structuredClone(what); return ask(() => { if (!names.has(key)) return; if (now.full) throw new Error("QuotaExceededError"); kept.set(key, own); }); } });
  one.commit = () => queueMicrotask(() => { try { one.made.result = one.work(); } catch (error) { one.error = error; return one.onabort(); } one.oncomplete(); });
  return one;
};
Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => { const ask = /** @type {any} */ ({ result: { transaction: left } }); queueMicrotask(() => ask.onsuccess()); return ask; } } });
Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (name, how, work = how) => { if (names.has(name)) throw new Error("TimeoutError"); names.set(name, now); try { return await work({ name }); } finally { names.delete(name); } } } });
let n = 0;
/** One page of this service. @param {string} url @param {{ deaf?: boolean, own?: boolean }} [how] deaf: it hears nothing till `hears` is called; own: the store that the other parts of the page use, once in a program */
export async function leaf(url, { deaf = false, own = false } = {}) {
  const page = now = /** @type {any} */ ({ url, saves: 0, held: null, news: [] }), store = await import(`../src/web/base/store.mjs${own ? "" : `?${n++}`}`); let end = new AbortController();
    page.hears = async () => {
    end.abort(); end = new AbortController();
    const line = await real(new URL("/api/events", page.url), { signal: end.signal }), read = /** @type {any} */ (line.body).pipeThrough(new TextDecoderStream()); let left = "";
    void (async () => { for await (const piece of read) { const all = (left + piece).split("\n\n"); left = all.pop() ?? ""; for (const one of all) if (one.startsWith("event: files\n")) { page.news.push(JSON.parse(one.slice(one.indexOf("data: ") + 6))); store.take(page.news.at(-1)); } } })().catch(() => undefined);
  };
  /** For how long the line that stays longest was to stay. */
  page.stay = () => longest; longest = 0;
  page.close = () => { end.abort(); for (const [name, own] of names) if (own === page) names.delete(name); };
  page.says = () => { const read = el => [el.textContent, ...el.children.flatMap(read)].filter(Boolean); return read(document.body); };
  page.lines = () => [...document.body.children].flatMap(box => [...box.children]);
  for (const line of page.lines()) line.remove();
  if (!deaf) await page.hears();
  await store.load(); await store.waited();
  return Object.assign(page, store);
}
