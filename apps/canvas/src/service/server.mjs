// The canvas as a page on this machine: http://127.0.0.1:<port>. Serves the wall, the canvas's files and the changes to them, and tells every open page when
// something on disk changed. Only this machine reaches it, and only its own page may write: another site open in the same browser cannot.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CanvasError, LIMITS, TYPES } from "./folder.mjs";
import { safePath } from "../board/format.mjs";
import { imports, joinRuntime, runPage, runPolicy, stillPolicy } from "../board/page.mjs";
import { Studio } from "../picture/studio.mjs";

const src = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The page itself: its own scripts, never one that lies in the canvas; nothing from outside but fonts; frames only of its own; shown in another page only on this machine. */
const pagePolicy = (/** @type {string} */ from) => `default-src 'none'; script-src ${from}/web/ ${from}/board/; frame-ancestors 'self' http://localhost:* http://*.localhost:* http://127.0.0.1:* https://localhost:*; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; frame-src 'self' data: blob:; form-action 'none'; base-uri 'self'; object-src 'none'`;
const loopback = (/** @type {string} */ host) => /^(localhost|[a-z0-9-]+\.localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d+)?$/i.test(host);

/** Shown in the computer's own window of files, with nothing opened. @param {string} at */
const reveal = at => new Promise((done, failed) => { const [run, ...words] = process.platform === "darwin" ? ["open", "-R", at] : process.platform === "win32" ? ["explorer", `/select,${at}`] : ["xdg-open", dirname(at)]; execFile(run, words, error => error && process.platform !== "win32" ? failed(error) : done(undefined)); });

/** Everything a running board needs in one text. */
export async function runtimeText() {
  const [reader, runtime] = await Promise.all([readFile(join(src, "board/parse.mjs"), "utf8"), readFile(join(src, "board/runtime.js"), "utf8")]);
  return joinRuntime(reader, runtime);
}

/** @param {import("./folder.mjs").Folder} folder @param {{ port?: number, idleMs?: number, log?: (line: string) => void, onIdle?: () => void }} [options] */
export async function serve(folder, { port = 0, idleMs = 0, log = () => undefined, onIdle = () => undefined } = {}) {
  const runtime = await runtimeText(), key = randomBytes(12).toString("hex"), pass = randomBytes(12).toString("hex");
  /** @type {Set<import("node:http").ServerResponse>} */
  const open = new Set();
  let used = Date.now(), last = await folder.read(), origin = "", leaving = false;
  /** What pages wrote since `last` was read. A text by its hash, null for a board taken away. @type {{ files: Map<string, string | null>, index: string | null }} */
  const saved = { files: new Map(), index: null };
  /** Whether a page knows the list as one that cannot be read, or has a board that can only be saved once it can be: it is told when that is so. */
  let waits = false;
  const studio = new Studio(folder, () => origin, pass);
  const tell = (/** @type {string} */ kind, /** @type {unknown} */ data) => { for (const answer of open) answer.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`); };

  const state = async () => { const { now, seq } = await folder.inTurn(async () => ({ now: await folder.read(), seq: folder.saves })), [comments, versions, chosen] = await Promise.all([folder.comments(), folder.versions(), folder.looking()]); waits ||= now.broken; return { pass, seq, name: now.index.title || basename(folder.root) || "画布", root: folder.root, index: now.index, indexHash: now.indexHash, files: now.files, trouble: now.trouble, broken: now.broken, threads: comments.threads, versions: versions.map(({ index: _index, ...rest }) => rest), page: chosen?.page ?? null }; };
  const news = async (/** @type {{ files: boolean, side: boolean }} */ what) => {
    // Between two saves, never beside one: what is told is then newer or older than a save, and says which.
    if (what.files) await folder.guard().catch(error => log(`没有护住人改的：${error.message}`));
    if (what.files) await folder.inTurn(async () => {
      const now = await folder.read(), files = /** @type {Record<string, { text: string, hash: string } | null>} */ ({});
      for (const [path, file] of Object.entries(now.files)) if (last.files[path]?.hash !== file.hash) files[path] = file;
      for (const path of Object.keys(last.files)) if (!now.files[path]) files[path] = null;
      // Written by a page and undone by someone else before it was looked at: nothing seems to have changed, but the page thinks it stands.
      for (const [path, wrote] of saved.files) if ((now.files[path]?.hash ?? null) !== wrote) files[path] = now.files[path] ?? null;
      const moved = now.indexHash !== last.indexHash || saved.index !== null && saved.index !== now.indexHash || Object.values(files).some(file => file === null) || Object.keys(files).some(path => !last.files[path]) || now.broken !== last.broken || waits && !now.broken;
      if (!now.broken) waits = false;
      last = now; saved.files.clear(); saved.index = null;
      if (moved || Object.keys(files).length) tell("files", { seq: folder.saves, files, ...moved ? { index: now.index, indexHash: now.indexHash } : {}, trouble: now.trouble, broken: now.broken });
    });
    if (!what.side) return;
    const [comments, versions] = await Promise.all([folder.comments(), folder.versions()]); tell("side", { threads: comments.threads, versions: versions.map(({ index: _index, ...rest }) => rest) });
    // By itself: it may have to wait for another program, and what was said does not wait with it.
    void folder.lost().then(lost => { if (lost.length) tell("lost", { lost }); }).catch(error => log(`没有读到什么没了：${error.message}`));
  };
  /** A page that is only taken anew is back in a moment. */
  const leave = () => { if (leaving && !open.size) setTimeout(() => { if (leaving && !open.size) onIdle(); }, 4000).unref(); };
  /** Its folder was moved: whoever looks is told, and this service ends, so that nothing goes on at the old place. */
  let moved = false;
  const there = setInterval(async () => { if (moved || !await folder.gone()) return; moved = true; tell("moved", null); setTimeout(onIdle, 300); }, 1500); there.unref();
  // One after the other: of two side by side, the one that read earlier could be told later, and the page would stay at what was.
  let telling = Promise.resolve();
  const unwatch = folder.watch(what => { telling = telling.then(() => news(what)).catch(error => log(`读新内容出错：${error.message}`)); });

  /** @type {Record<string, (body: any, url: URL) => Promise<any>>} */
  const writes = {
    "/api/save": async body => { const said = await folder.save(body); waits ||= Object.keys(said.held).length > 0; for (const [path, wrote] of Object.entries(said.hashes)) saved.files.set(path, wrote); if (body.index && said.indexHash) saved.index = said.indexHash; return said; },
    "/api/say": body => folder.say(body, "使用者"),
    "/api/reply": body => folder.reply(Number(body.id), String(body.text ?? ""), "使用者"),
    "/api/settle": body => folder.settle(Number(body.id), body.state === "done" ? "done" : "open"),
    "/api/unsay": body => folder.unsay(Number(body.id)),
    "/api/keep": async body => { const made = await folder.keep(String(body.say ?? ""), "使用者"); return made ? { n: made.n } : { n: null }; },
    "/api/where": async body => { const at = await folder.taken(String(body.name ?? "")); await reveal(at).catch(() => { throw new CanvasError(`它在 ${at}`, "SHOW"); }); return { ok: true }; },
    "/api/view": async body => { await folder.look(body); return { ok: true }; },
  };

  const server = createServer(async (ask, answer) => {
    used = Date.now();
    const host = ask.headers.host ?? "";
    const send = (/** @type {number} */ code, /** @type {string | Buffer} */ body, /** @type {string} */ type, /** @type {Record<string, string>} */ more = {}) => { answer.writeHead(code, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-site", ...more }); answer.end(ask.method === "HEAD" ? undefined : body); };
    const json = (/** @type {unknown} */ value, code = 200) => send(code, JSON.stringify(value), TYPES[".json"]);
    try {
      if (!loopback(host)) return send(403, "only this machine", "text/plain");
      const from = `http://${host}`, url = new URL(ask.url ?? "/", from), path = decodeURIComponent(url.pathname);
      if (ask.method === "GET" || ask.method === "HEAD") {
        if (path === "/") return send(200, await readFile(join(src, "web/index.html")), TYPES[".html"], { "content-security-policy": pagePolicy(from) });
        const own = /^\/((?:web|board)\/(?:[a-z]+\/)?[a-z0-9-]+\.(?:mjs|js|css|svg))$/.exec(path);
        if (own) return send(200, await readFile(join(src, own[1])), TYPES[extname(own[1])]);
        if (path === "/favicon.ico") return send(204, "", "image/x-icon", { "cross-origin-resource-policy": "cross-origin" });
        if (path === "/still") return send(200, "<!doctype html><title></title>", TYPES[".html"], { "content-security-policy": stillPolicy(from) });
        if (path === "/api/state") return json(await state());
        if (path === "/api/who") return json({ root: folder.root, eyes: open.size });
        if (path === "/api/events") {
          answer.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
          answer.write(": here\n\n"); open.add(answer);
          const beat = setInterval(() => { used = Date.now(); answer.write(": still\n\n"); }, 25_000);
          ask.on("close", () => { clearInterval(beat); open.delete(answer); leave(); });
          return;
        }
        const version = /^\/api\/versions\/(\d+)$/.exec(path);
        if (version) { const found = await folder.version(Number(version[1])); return json({ n: found.n, say: found.say, at: found.at, index: found.index, files: found.texts }); }
        // What a board may read is told to nobody but the page: its frames stand in no origin, so a site elsewhere could ask for it as well, if it knew the way.
        const inner = /^\/(run|files)\/([0-9a-f]+)\/(.+)$/.exec(path);
        if (inner && inner[2] !== pass) return send(404, "not here", "text/plain");
        if (inner?.[1] === "run") {
          const file = inner[3], n = Number(url.searchParams.get("version") ?? 0), files = n ? (await folder.version(n)).texts : (await folder.read()).files;
          if (!files[file]) return send(404, "没有这一块", "text/plain; charset=utf-8");
          const sources = /** @type {Record<string, string>} */ ({}), take = (/** @type {string} */ name) => { if (!files[name] || name in sources) return; sources[name] = files[name].text; for (const more of imports(files[name].text, name)) take(more); };
          take(file);
          let values = {}; try { values = JSON.parse(url.searchParams.get("values") ?? "{}"); } catch { /* as if none were given */ }
          const folderOf = file.includes("/") ? `${dirname(file)}/` : "";
          return send(200, runPage({ file, sources, runtime, base: `${from}/files/${pass}/${folderOf}`, mode: url.searchParams.get("mode") === "still" ? "still" : "play", values, rings: (url.searchParams.get("rings") ?? "").split(",").filter(id => /^[\d.]+$/.test(id)).slice(0, 60) }), TYPES[".html"], { "content-security-policy": runPolicy(from, `${from}/files/${pass}/`) });
        }
        if (inner) {
          const file = inner[3], type = TYPES[extname(file).toLowerCase()];
          if (!type || !safePath(file)) return send(404, "not here", "text/plain");
          const body = await folder.bytes(file).catch(error => { if (error instanceof CanvasError) throw error; return null; });
          // A board reads its data and pictures from an origin that is not this one.
          return body ? send(200, body, type, { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }) : send(404, "not here", "text/plain");
        }
        return send(404, "not here", "text/plain");
      }
      if (ask.method !== "POST") return send(405, "no", "text/plain");
      // A header no form and no other site can set without asking first, and the asking is never answered.
      if (ask.headers["x-canvas"] !== "1" || ask.headers.origin && ask.headers.origin !== from) return send(403, "only the canvas's own page writes", "text/plain");
      const body = await take(ask, path === "/api/upload" ? LIMITS.asset : 32 * 1024 * 1024);
      if (path === "/api/upload") return json({ path: await folder.addAsset(url.searchParams.get("name") ?? "", body) });
      const given = JSON.parse(body.toString("utf8") || "{}");
      if (path === "/api/picture") { const made = await studio.picture(given), kept = given.keep ? await folder.takeOut(made.name, made.body).catch(error => { log(`没有留下一份：${error.message}`); return null; }) : null; return send(200, made.body, made.type, { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(made.name)}`, ...kept ? { "x-canvas-kept": encodeURIComponent(kept) } : {} }); }
      // Asked to end with somebody looking, it ends when they have gone; asked for again, it stays.
      if (path === "/api/stop" && given.key === key && given.when) { leaving = given.when === "alone"; json({ ok: true, eyes: open.size }); leave(); return; }
      if (path === "/api/stop" && given.key === key) { json({ ok: true }); setTimeout(onIdle, 30); return; }
      const work = writes[path];
      if (!work) return send(404, "not here", "text/plain");
      const done = await work(given, url);
      return json(done, done?.ok === false ? 409 : 200);
    } catch (error) {
      const known = error instanceof CanvasError, message = error instanceof Error ? error.message : String(error);
      if (!known) log(`${ask.method} ${ask.url} ${message}`);
      if (!answer.headersSent) json({ error: message, code: known ? error.code : "FAILED" }, known ? error.code === "GONE" ? 404 : 400 : 500); else answer.end();
    }
  });
  await new Promise((done, failed) => { server.once("error", failed); server.listen(port, "127.0.0.1", () => done(undefined)); });
  const at = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  origin = `http://127.0.0.1:${at}`;
  const idle = idleMs ? setInterval(() => { if (!open.size && Date.now() - used > idleMs) onIdle(); }, Math.min(idleMs, 60_000)) : null;
  idle?.unref();
  return {
    port: at, url: `${origin}/`, key, studio,
    close: async () => { clearInterval(there); if (idle) clearInterval(idle); unwatch(); for (const answer of open) answer.end(); await studio.close(); const gone = new Promise(done => server.close(done)); server.closeAllConnections(); await gone; },
  };
}
/** @param {import("node:http").IncomingMessage} ask @param {number} most @returns {Promise<Buffer>} */
async function take(ask, most) {
  const parts = []; let size = 0;
  for await (const part of ask) { size += part.length; if (size > most) throw new CanvasError("太大", "SIZE"); parts.push(part); }
  return Buffer.concat(parts);
}
