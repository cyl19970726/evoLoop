// Where the wall is seen from. A point of the wall (wx, wy) stands on the screen at wx * z + x.
import { bounds, noteBox } from "../../board/format.mjs";
import { S, emit, shownBoards, shownNotes } from "../base/store.mjs";
import { clamp } from "../base/ui.mjs";

export const ZOOM = { min: 0.01, max: 8 };
/** @type {HTMLElement} */ let stage;
/** @type {HTMLElement} */ let world;
let settle = 0, flying = 0, waiting = 0;
export function setCamera(/** @type {HTMLElement} */ stageEl, /** @type {HTMLElement} */ worldEl) { stage = stageEl; world = worldEl; new ResizeObserver(() => { box = null; put(); }).observe(stage); }
/** @type {DOMRect | null} */ let box = null;
export const stageBox = () => box ??= stage.getBoundingClientRect();

/** Drawn as one picture while it moves, sharp again a moment after it stopped. */
function put() {
  if (!waiting) waiting = requestAnimationFrame(() => {
    waiting = 0;
    const { x, y, z } = S.cam;
    world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
    stage.style.setProperty("--dot", `${dotStep(z)}px`); stage.style.setProperty("--dx", `${x}px`); stage.style.setProperty("--dy", `${y}px`);
    emit("camera");
  });
  if (!world.classList.contains("moving")) world.classList.add("moving");
  clearTimeout(settle);
  settle = window.setTimeout(() => { world.classList.remove("moving"); emit("still"); }, 140);
}
const dotStep = (/** @type {number} */ z) => { let step = 24 * z; while (step < 14) step *= 2; while (step > 40) step /= 2; return step; };

export const toWorld = (/** @type {number} */ sx, /** @type {number} */ sy) => { const at = stageBox(); return { x: (sx - at.left - S.cam.x) / S.cam.z, y: (sy - at.top - S.cam.y) / S.cam.z }; };
export const toStage = (/** @type {number} */ wx, /** @type {number} */ wy) => ({ x: wx * S.cam.z + S.cam.x, y: wy * S.cam.z + S.cam.y });
export function moveTo(/** @type {{ x: number, y: number, z: number }} */ next) { cancelAnimationFrame(flying); S.cam = { ...next, z: clamp(next.z, ZOOM.min, ZOOM.max) }; put(); }
export const pan = (/** @type {number} */ dx, /** @type {number} */ dy) => moveTo({ x: S.cam.x + dx, y: S.cam.y + dy, z: S.cam.z });
/** The point under the pointer stays under it. */
export function zoomAt(/** @type {number} */ sx, /** @type {number} */ sy, /** @type {number} */ z) {
  const at = stageBox(), px = sx - at.left, py = sy - at.top, next = clamp(z, ZOOM.min, ZOOM.max), k = next / S.cam.z;
  moveTo({ x: px - (px - S.cam.x) * k, y: py - (py - S.cam.y) * k, z: next });
}
export const zoomMiddle = (/** @type {number} */ z, smooth = true) => { const at = stageBox(), px = at.width / 2, py = at.height / 2, next = clamp(z, ZOOM.min, ZOOM.max), k = next / S.cam.z; fly({ x: px - (px - S.cam.x) * k, y: py - (py - S.cam.y) * k, z: next }, smooth ? 160 : 0); };
export function fly(/** @type {{ x: number, y: number, z: number }} */ to, ms = 260) {
  cancelAnimationFrame(flying);
  if (!ms || matchMedia("(prefers-reduced-motion: reduce)").matches) return moveTo(to);
  const from = { ...S.cam }, start = performance.now(), at = stageBox(), cx = at.width / 2, cy = at.height / 2;
  // The middle of the picture goes straight and the zoom by equal shares, so it neither swings nor jumps.
  const a = { x: (cx - from.x) / from.z, y: (cy - from.y) / from.z }, b = { x: (cx - to.x) / to.z, y: (cy - to.y) / to.z };
  const go = (/** @type {number} */ now) => {
    const t = clamp((now - start) / ms, 0, 1), k = 1 - (1 - t) ** 3, z = from.z * (to.z / from.z) ** k;
    S.cam = { z, x: cx - (a.x + (b.x - a.x) * k) * z, y: cy - (a.y + (b.y - a.y) * k) * z };
    if (t >= 1) S.cam = { ...to, z: clamp(to.z, ZOOM.min, ZOOM.max) };
    put();
    if (t < 1) flying = requestAnimationFrame(go);
  };
  flying = requestAnimationFrame(go);
}
/** @param {{ x: number, y: number, w: number, h: number } | null} area @param {{ most?: number, ms?: number, pad?: number }} [how] */
export function fit(area, { most = 1, ms = 260, pad = 56 } = {}) { if (area) fly(fitted(area, { most, pad }), ms); }
/** @param {{ x: number, y: number, w: number, h: number }} area @param {{ most?: number, pad?: number }} [how] @returns {Cam} */
function fitted(area, { most = 1, pad = 56 } = {}) {
  const at = stageBox(), right = document.querySelector(".panel.open") ? 292 : 0, w = at.width - right, head = 40;
  const z = clamp(Math.min((w - pad * 2) / area.w, (at.height - pad * 2 - head - 40) / area.h), ZOOM.min, most);
  return { z, x: (w - area.w * z) / 2 - area.x * z, y: (at.height - 40 + head - area.h * z) / 2 - area.y * z };
}
export const everything = () => bounds([...shownBoards().map(path => S.index.boards[path]), ...shownNotes().map(id => noteBox(S.index.notes[id]))]);
export const fitAll = (ms = 260) => fit(everything(), { ms });
/** Where one stood before looking at all of it, and where that brought one. @type {{ from: Cam, at: Cam } | null} */ let left = null;
/** @typedef {{ x: number, y: number, z: number }} Cam */
export const canGoBack = () => !!left && Math.abs(S.cam.x - left.at.x) < 2 && Math.abs(S.cam.y - left.at.y) < 2 && Math.abs(S.cam.z / left.at.z - 1) < 0.005;
/** The piece of the wall that was in front of one then, while it is all in sight. */
export const wasSeen = () => { if (!left || !canGoBack()) return null; const { x, y, z } = left.from, at = stageBox(); return { x: -x / z, y: -y / z, w: at.width / z, h: at.height / z }; };
/** @param {boolean} [orBack] pressed where it says so: back to where one stood */
export function seeAll(orBack = false) {
  if (left && canGoBack()) { const { from } = left; if (!orBack) return; left = null; return fly(from); }
  const area = everything(), at = area && fitted(area);
  if (!at) return;
  left = Math.abs(S.cam.z / at.z - 1) < 0.02 ? null : { from: { ...S.cam }, at };
  fly(at);
}
export const fitBoard = (/** @type {string} */ path, ms = 260) => fit(S.index.boards[path] ?? null, { ms, most: 2 });
/** What part of the wall is on the screen. */
export const seen = () => { const at = stageBox(), a = { x: -S.cam.x / S.cam.z, y: -S.cam.y / S.cam.z }; return { ...a, w: at.width / S.cam.z, h: at.height / S.cam.z }; };
