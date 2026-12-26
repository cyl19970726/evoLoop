// The only way out of the page: the small service that holds the canvas's folder.

const origin = location.origin;
/** Where the boards read from: told to this page alone, with the first state. */
let pass = "";
async function post(/** @type {string} */ path, /** @type {any} */ body) {
  const answer = await fetch(path, { method: "POST", headers: { "x-canvas": "1", ...body instanceof Blob ? {} : { "content-type": "application/json" } }, body: body instanceof Blob ? body : JSON.stringify(body) });
  const said = await answer.json().catch(() => ({ error: `服务回了 ${answer.status}` }));
  if (!answer.ok && answer.status !== 409) throw new Error(said.error ?? `服务回了 ${answer.status}`);
  return said;
}
const path = (/** @type {string} */ file) => file.split("/").map(encodeURIComponent).join("/");
export const net = {
  origin,
  state: async () => { const answer = await fetch("/api/state"); if (!answer.ok) throw new Error((await answer.json().catch(() => null))?.error ?? "读不到这张画布"); const said = await answer.json(); const moved = !!pass && pass !== said.pass; pass = said.pass; return { ...said, moved }; },
  version: async (/** @type {number} */ n) => (await fetch(`/api/versions/${n}`)).json(),
  save: (/** @type {any} */ given) => post("/api/save", given),
  say: (/** @type {any} */ given) => post("/api/say", given),
  reply: (/** @type {number} */ id, /** @type {string} */ text) => post("/api/reply", { id, text }),
  settle: (/** @type {number} */ id, /** @type {"open" | "done"} */ state) => post("/api/settle", { id, state }),
  unsay: (/** @type {number} */ id) => post("/api/unsay", { id }),
  keep: (/** @type {string} */ say) => post("/api/keep", { say }),
  view: (/** @type {any} */ view) => post("/api/view", view).catch(() => undefined),
  upload: async (/** @type {Blob} */ file, /** @type {string} */ name) => /** @type {string} */ ((await post(`/api/upload?name=${encodeURIComponent(name)}`, file)).path),
  picture: async (/** @type {any} */ ask) => {
    const answer = await fetch("/api/picture", { method: "POST", headers: { "x-canvas": "1", "content-type": "application/json" }, body: JSON.stringify(ask) });
    if (!answer.ok) throw new Error((await answer.json().catch(() => null))?.error ?? "没有做出来");
    const name = /filename\*=UTF-8''([^;]+)/.exec(answer.headers.get("content-disposition") ?? "")?.[1];
    const kept = answer.headers.get("x-canvas-kept");
    return { blob: await answer.blob(), name: name ? decodeURIComponent(name) : "画布", kept: kept && decodeURIComponent(kept) };
  },
  where: (/** @type {string} */ name) => post("/api/where", { name }),
  /** @param {string} file @param {"play" | "still"} mode @param {{ version?: number, values?: object, rings?: string[] }} [more] rings: things to draw a line round */
  run: (file, mode, more = {}) => `/run/${pass}/${path(file)}?mode=${mode}${more.version ? `&version=${more.version}` : ""}${more.values ? `&values=${encodeURIComponent(JSON.stringify(more.values))}` : ""}${more.rings?.length ? `&rings=${more.rings.join(",")}` : ""}`,
  files: (/** @type {string} */ file) => `${origin}/files/${pass}/${file.includes("/") ? `${path(file.replace(/\/[^/]*$/, ""))}/` : ""}`,
  /** @param {(kind: "files" | "side" | "lost" | "back" | "away" | "moved", data: any) => void} tell */
  listen: tell => {
    const line = new EventSource("/api/events");
    let away = false;
    line.addEventListener("files", event => tell("files", JSON.parse(/** @type {MessageEvent} */ (event).data)));
    line.addEventListener("side", event => tell("side", JSON.parse(/** @type {MessageEvent} */ (event).data)));
    line.addEventListener("lost", event => tell("lost", JSON.parse(/** @type {MessageEvent} */ (event).data)));
    line.addEventListener("moved", () => tell("moved", null));
    line.addEventListener("error", () => { if (!away) { away = true; tell("away", null); } });
    line.addEventListener("open", () => { if (away) { away = false; tell("back", null); } });
  },
};
