// Cutting a picture to a part of itself. The file stays whole; only which part is shown is written down, so the rest can always be brought back.
import { S, commit, emit, select } from "../base/store.mjs";
import { stageBox, toStage } from "../wall/camera.mjs";
import { boxOf, elOf } from "../wall/frames.mjs";
import { areaOf, noteEl } from "../wall/notes.mjs";
import { style } from "./edit.mjs";
import { net } from "../base/net.mjs";
import { h, icon } from "../base/ui.mjs";

/** @type {null | ((keep: boolean) => void)} */ let finish = null;
export const cropping = () => !!finish;
export const endCrop = (keep = true) => { const end = finish; finish = null; end?.(keep); };

/** What a film shows right now, as a picture to cut on. @param {Element | null | undefined} film */
function still(film) {
  const sheet = document.createElement("canvas");
  if (!film || film.localName !== "video") return "";
  const video = /** @type {HTMLVideoElement} */ (film); sheet.width = video.videoWidth; sheet.height = video.videoHeight; sheet.getContext("2d")?.drawImage(video, 0, 0);
  return sheet.width ? sheet.toDataURL("image/jpeg", 0.85) : "";
}
/** @param {{ board?: string, mark?: string, note?: string }} what */
export async function crop(what) {
  endCrop();
  const el = what.board && what.mark ? /** @type {HTMLImageElement | null} */ (elOf(what.board, what.mark)) : null, note = what.note ? S.index.notes[what.note] : null;
  if (!el && note?.kind !== "image" && note?.kind !== "video") return false;
  const src = el && el.localName !== "video" ? el.currentSrc || el.src : note?.kind === "image" ? `${net.files("")}${note.src}` : still(el ?? noteEl(what.note ?? "")?.querySelector("video")), look = el ? getComputedStyle(el) : null, said = String(el ? look?.getPropertyValue("object-view-box") : note?.css?.objectViewBox ?? note?.css?.["object-view-box"] ?? "");
  const whole = new Image(); whole.src = src; try { await whole.decode(); } catch { return false; }
  const area = el && what.board ? boxOf(what.board, el) : areaOf(what.note ?? ""), inset = /inset\(([^)]*)\)/.exec(said)?.[1].split(/\s+/).map(n => parseFloat(n) / 100), [t = 0, r = t, b = t, l = r] = inset ?? [];
  // The part shown now, in parts of the whole picture.
  let cut = { l, t, r: 1 - r, b: 1 - b };
  if (!inset && look?.objectFit === "cover") { const k = Math.max(area.w / whole.naturalWidth, area.h / whole.naturalHeight), w = area.w / k / whole.naturalWidth, tall = area.h / k / whole.naturalHeight; cut = { l: (1 - w) / 2, r: (1 + w) / 2, t: (1 - tall) / 2, b: (1 + tall) / 2 }; }
  const full = { w: area.w / (cut.r - cut.l), h: area.h / (cut.b - cut.t) }, at = { x: area.x - cut.l * full.w, y: area.y - cut.t * full.h };
  const back = h("img.crop-all", { src, alt: "", draggable: false }), front = h("img.crop-in", { src, alt: "", draggable: false }), frame = h("div.crop-frame", { data: { side: "move" } }, ["nw", "n", "ne", "e", "se", "s", "sw", "w"].map(side => h("i", { data: { side } })));
  const bar = h("div.bar.crop-bar", null, h("button.tb", { type: "button", onclick: () => { cut = { l: 0, t: 0, r: 1, b: 1 }; lay(); } }, "整张"), h("button.tb", { type: "button", onclick: () => { endCrop(false); emit("replace-picture"); } }, icon("image", 15), "换一张"), h("button.tb.main", { type: "button", onclick: () => endCrop() }, "好了"));
  const box = h("div.crop", null, back, front, frame, bar);
  const lay = () => {
    const from = toStage(at.x, at.y), w = full.w * S.cam.z, tall = full.h * S.cam.z;
    for (const one of [back, front]) Object.assign(one.style, { left: `${from.x}px`, top: `${from.y}px`, width: `${w}px`, height: `${tall}px` });
    front.style.clipPath = `inset(${cut.t * 100}% ${(1 - cut.r) * 100}% ${(1 - cut.b) * 100}% ${cut.l * 100}%)`;
    Object.assign(frame.style, { left: `${from.x + cut.l * w}px`, top: `${from.y + cut.t * tall}px`, width: `${(cut.r - cut.l) * w}px`, height: `${(cut.b - cut.t) * tall}px` });
    const room = stageBox(); Object.assign(bar.style, { left: `${Math.min(room.width - 260, Math.max(8, from.x + cut.l * w))}px`, top: `${Math.min(room.height - 120, from.y + cut.b * tall + 10)}px` });
  };
  box.addEventListener("pointerdown", event => {
    event.stopPropagation();
    const side = event.target instanceof HTMLElement ? event.target.dataset.side : "";
    if (!side) { if (event.target === box || event.target === back) endCrop(); return; }
    const from = { ...cut }, x = event.clientX, y = event.clientY, least = 0.02;
    const go = (/** @type {PointerEvent} */ now) => {
      const dx = (now.clientX - x) / S.cam.z / full.w, dy = (now.clientY - y) / S.cam.z / full.h, hold = (/** @type {number} */ n, /** @type {number} */ low, /** @type {number} */ high) => Math.min(high, Math.max(low, n));
      if (side === "move") { const mx = hold(dx, -from.l, 1 - from.r), my = hold(dy, -from.t, 1 - from.b); cut = { l: from.l + mx, r: from.r + mx, t: from.t + my, b: from.b + my }; }
      else cut = { l: side.includes("w") ? hold(from.l + dx, 0, from.r - least) : from.l, r: side.includes("e") ? hold(from.r + dx, from.l + least, 1) : from.r, t: side.includes("n") ? hold(from.t + dy, 0, from.b - least) : from.t, b: side.includes("s") ? hold(from.b + dy, from.t + least, 1) : from.b };
      lay();
    };
    const up = () => { removeEventListener("pointermove", go); removeEventListener("pointerup", up); };
    addEventListener("pointermove", go); addEventListener("pointerup", up);
  });
  const keys = (/** @type {KeyboardEvent} */ event) => { if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endCrop(event.key === "Enter"); } };
  addEventListener("keydown", keys, true);
  document.querySelector(".stage")?.append(box); lay();
  select(what.note ? { notes: [what.note] } : { board: what.board, els: [what.mark ?? ""] });
  document.body.classList.add("cropping");
  finish = keep => {
    removeEventListener("keydown", keys, true); box.remove(); document.body.classList.remove("cropping");
    if (!keep) return;
    const n = (/** @type {number} */ x) => `${Math.round(x * 10000) / 100}%`, uncut = cut.l < 0.001 && cut.t < 0.001 && cut.r > 0.999 && cut.b > 0.999, view = uncut ? null : `inset(${n(cut.t)} ${n(1 - cut.r)} ${n(1 - cut.b)} ${n(cut.l)})`;
    const next = { x: Math.round(at.x + cut.l * full.w), y: Math.round(at.y + cut.t * full.h), w: Math.round((cut.r - cut.l) * full.w), h: Math.round((cut.b - cut.t) * full.h) };
    if (note && what.note) { const id = what.note; commit("裁图", { index: draft => { const one = draft.notes[id]; if (!one) return; Object.assign(one, next); one.css = { ...one.css, objectViewBox: view ?? undefined }; if (!Object.values(one.css).some(value => value !== undefined)) delete one.css; } }); return; }
    const free = /absolute|fixed/.test(look?.position ?? "");
    style({ "object-view-box": view, "object-fit": null, width: `${next.w}px`, height: `${next.h}px`, ...free ? { left: `${Math.round(parseFloat(look?.left ?? "0") + next.x - area.x)}px`, top: `${Math.round(parseFloat(look?.top ?? "0") + next.y - area.y)}px` } : {} }, "裁图");
  };
  return true;
}
