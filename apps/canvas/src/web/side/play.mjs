// Using a board for real: over the whole page, or where it stands on the wall. It runs in a frame of its own origin, kept away from this page.
import { nameOf, reading } from "../../board/format.mjs";
import { S, emit } from "../base/store.mjs";
import { net } from "../base/net.mjs";
import { flush, onItsWay } from "../base/store.mjs";
import { h, iconButton, toast, writing } from "../base/ui.mjs";

/** An address outside: a board may ask for it by itself, so the person says yes, and sees which. @param {unknown} href */
export function leave(href) {
  if (typeof href !== "string" || !/^(https?|mailto):/i.test(href)) return;
  toast(`要去 ${href.replace(/^https?:\/\//i, "").slice(0, 60)}`, { label: "打开", run: () => window.open(href, "_blank", "noopener") });
}
/** @type {null | { close: () => void }} */ let playing = null;
export const isPlaying = () => !!playing;
/** @param {string} file @param {{ still?: boolean, files?: string[] }} [how] still: only looking at it, big; files: these and no others, else the whole page */
export async function play(file, how = {}) {
  playing?.close();
  if (S.saving) await flush();
  /** @type {string[]} */ let been = []; let now = file, fit = true;
  const list = () => how.files?.includes(now) ? how.files.filter(one => S.index.boards[one]) : reading(S.index, S.index.boards[now]?.page);
  const name = h("b"), count = h("span.num"), hold = h("div.hold"), back = iconButton("left", "上一块", () => step(-1)), on = iconButton("right", "下一块", () => step(1)), size = h("button.tb", { type: "button", onclick: () => { fit = !fit; size.textContent = fit ? "原大" : "合适"; lay(); } }, "原大");
  /** Back on the wall, at this board: there it can be written on and spoken of. @param {any} what */
  const onWall = what => { const file = now; close(); emit("on-wall", { file, ...what }); };
  /** @type {HTMLIFrameElement | null} */ let frame = null;
  const show = (/** @type {string} */ path) => {
    now = path;
    if (onItsWay(path)) toast("刚才改的还没存上，这里看到的是之前的");
    const board = S.index.boards[path];
    frame?.remove();
    frame = /** @type {HTMLIFrameElement} */ (h("iframe", { title: nameOf(S.index, path), sandbox: "allow-scripts allow-forms allow-modals", src: net.run(path, how.still && !board.is_interactive ? "still" : "play") }));
    hold.append(frame); name.textContent = nameOf(S.index, path);
    const all = list(), at = all.indexOf(path); count.textContent = at < 0 ? "" : `${at + 1} / ${all.length}`; back.disabled = at <= 0; on.disabled = at < 0 || at >= all.length - 1;
    lay();
    frame.addEventListener("load", () => { if (!writing(document.activeElement)) frame?.focus(); });
  };
  const lay = () => {
    if (!frame) return;
    const board = S.index.boards[now], room = hold.getBoundingClientRect(), pad = document.fullscreenElement ? 0 : 20, z = fit ? Math.min((room.width - pad * 2) / board.w, (room.height - pad * 2) / board.h, document.fullscreenElement ? 8 : 2) : 1;
    hold.style.overflow = fit ? "hidden" : "auto";
    Object.assign(frame.style, { width: `${board.w}px`, height: `${board.h}px`, transform: `scale(${z})`, left: `${Math.max(pad, (room.width - board.w * z) / 2)}px`, top: `${Math.max(pad, (room.height - board.h * z) / 2)}px` });
  };
  const step = (/** @type {number} */ by) => { const all = list(), next = all[all.indexOf(now) + by]; if (next) { been.push(now); show(next); } };
  const go = (/** @type {string} */ to) => { if (S.index.boards[to]) { been.push(now); show(to); } };
  const box = h("div.play", { role: "dialog", "aria-label": "演示" }, h("div.top", null, back, on, count, how.still ? null : iconButton("reset", "从头来", () => show(now)), name, iconButton("say", "指着说一句 C", () => onWall({ say: true })), size, iconButton("full", "全屏", () => void whole()), iconButton("x", "关上", () => close())), hold);
  const keys = (/** @type {KeyboardEvent} */ event) => { if (writing(event.target)) return; event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); close(); } else if (event.key === "ArrowRight" || event.key === "PageDown") step(1); else if (event.key === "ArrowLeft" || event.key === "PageUp") step(-1); else if (event.key.toLowerCase() === "r" && !event.metaKey && !event.ctrlKey) show(now); else if (how.still && event.key.toLowerCase() === "c" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); onWall({ say: true }); } };
  const heard = (/** @type {MessageEvent} */ event) => { if (!frame || event.source !== frame.contentWindow || !event.data?.canvas) return; if (event.data.type === "go") go(event.data.file); else if (event.data.type === "back") { const last = been.pop(); if (last) show(last); } else if (event.data.type === "open") { leave(event.data.href); } else if (event.data.type === "key") { if (event.data.key === "Escape") close(); else if (event.data.key === "ArrowRight") step(1); else if (event.data.key === "ArrowLeft") step(-1); else if (how.still && String(event.data.key).toLowerCase() === "c" && !event.data.held) onWall({ say: true }); } else if (event.data.type === "twice" && how.still) onWall({ at: { x: Number(event.data.x), y: Number(event.data.y) } }); };
  const watch = new ResizeObserver(lay);
  const whole = async () => {
    if (document.fullscreenElement) return void document.exitFullscreen();
    // A program that shows this page inside itself may say no by saying nothing.
    const done = await Promise.race([Promise.resolve(box.requestFullscreen?.() ?? Promise.reject()).then(() => true, () => false), new Promise(late => setTimeout(() => late(!!document.fullscreenElement), 2000))]);
    if (!done && box.isConnected) toast("这里不能全屏");
  };
  const close = () => { if (document.fullscreenElement) void document.exitFullscreen(); watch.disconnect(); removeEventListener("keydown", keys, true); removeEventListener("message", heard); box.remove(); playing = null; document.querySelector(/** @type {any} */ (".stage"))?.focus({ preventScroll: true }); emit("playing"); };
  addEventListener("keydown", keys, true); addEventListener("message", heard);
  document.body.append(box); watch.observe(hold); playing = { close }; show(file); emit("playing");
}
/** Runs where it stands, or stands still again. @param {string} file */
export function runHere(file) { if (S.live.has(file)) S.live.delete(file); else S.live.add(file); emit("page"); emit("live", { file }); }
