/**
 * How large one picture is shown and where it stands. It opens fitted to the frame and stays so until the person zooms; what they chose holds while
 * a newer picture takes its place, and starts over for another one (`slot`).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clampOffset, clampScale, fitScale, pannable, stepFrom, zoomAbout, type Point, type Size } from "./zoom";

/** Room left around a fitted picture. */
const margin = 16;
interface View { slot: string; scale: number | null; offset: Point }
const centred: Point = { x: 0, y: 0 };

export function useZoom(slot: string, size: Size | null) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [view, setView] = useState<View>({ slot, scale: null, offset: centred });
  if (view.slot !== slot) setView({ slot, scale: null, offset: centred });
  useLayoutEffect(() => {
    if (!frame) return;
    const measure = () => setBox(now => now && now.w === frame.clientWidth && now.h === frame.clientHeight ? now : { w: frame.clientWidth, h: frame.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);

  const fit = size && box ? fitScale(size, { w: box.w - margin * 2, h: box.h - margin * 2 }) : 1;
  const chosen = view.slot === slot ? view.scale : null;
  const scale = chosen === null ? fit : clampScale(chosen, fit);
  const offset = chosen === null || !size || !box ? centred : clampOffset(view.offset, size, scale, box);
  const now = useRef({ scale, offset, fit, size, box });
  now.current = { scale, offset, fit, size, box };

  /** `at`: what stays where it is, from the middle of the frame. */
  const zoomTo = (next: number, at: Point = centred) => {
    const { scale: from, offset: was, fit: least, size: picture, box: within } = now.current;
    if (!picture || !within) return;
    const to = clampScale(next, least);
    const held = clampOffset(zoomAbout(was, from, to, at), picture, to, within);
    now.current = { ...now.current, scale: to, offset: held };
    setView({ slot, scale: to, offset: held });
  };
  const fitted = () => setView({ slot, scale: null, offset: centred });
  const panTo = (to: Point) => {
    const { scale: at, size: picture, box: within } = now.current;
    if (!picture || !within || !pannable(picture, at, within)) return;
    setView({ slot, scale: at, offset: clampOffset(to, picture, at, within) });
  };
  const latest = useRef({ zoomTo, panTo });
  latest.current = { zoomTo, panTo };
  // Listened for directly: a wheel the page takes itself must be taken before it scrolls, which React's own listener cannot.
  useEffect(() => {
    if (!frame) return;
    const onWheel = (event: WheelEvent) => {
      const { scale: at, offset: was, size: picture, box: within } = now.current;
      if (!picture || !within) return;
      // A pinch on the trackpad comes as a wheel with ctrl held.
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = frame.getBoundingClientRect();
        latest.current.zoomTo(at * Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) / 100), { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 });
      } else if (pannable(picture, at, within)) {
        event.preventDefault();
        latest.current.panTo({ x: was.x - event.deltaX, y: was.y - event.deltaY });
      }
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [frame]);

  return {
    frame: setFrame, scale, offset, ready: !!size && !!box, percent: Math.round(scale * 100),
    canIn: !!size && !!box && stepFrom(scale, 1, fit) > scale, canOut: !!size && !!box && stepFrom(scale, -1, fit) < scale,
    movable: !!size && !!box && pannable(size, scale, box),
    zoomIn: () => zoomTo(stepFrom(now.current.scale, 1, now.current.fit)), zoomOut: () => zoomTo(stepFrom(now.current.scale, -1, now.current.fit)),
    fit: fitted, panTo,
    /** Between fitted and one to one. */
    toggle: (at: Point) => { if (Math.abs(now.current.scale - now.current.fit) < 0.001) zoomTo(1, at); else fitted(); },
  };
}
export type Zoom = ReturnType<typeof useZoom>;
