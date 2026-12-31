/** The day of one agent as a line of bars, with the hours over it. How wide a word is, is measured, not reckoned. */
import { useCallback, useState } from "react";
import { hoursOf, type Stretch } from "../../../shared/team-day";
import { clockTime, readTime } from "../../../shared/day";
import { waitingForYou } from "../../shell/state";
import { since } from "../today/order";

export interface Axis { from: number; to: number }
type Measure = (text: string) => number;
const context = document.createElement("canvas").getContext("2d");

/** For the empty line at the head of the bars: how wide it is, and how wide a text of its font is. */
export function useTrack(): [ref: (element: HTMLElement | null) => void, width: number, measure: Measure] {
  const [{ width, font }, set] = useState({ width: 0, font: "" });
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const look = () => { const style = getComputedStyle(element); set({ width: element.clientWidth, font: `${style.fontSize} ${style.fontFamily}` }); };
    const watching = new ResizeObserver(look);
    watching.observe(element); look();
    return () => watching.disconnect();
  }, []);
  const measure = useCallback((text: string) => { if (!context) return Infinity; context.font = font; return context.measureText(text).width; }, [font]);
  return [ref, width, measure];
}

const share = ({ from, to }: Axis, at: number): number => (at - from) / Math.max(1, to - from) * 100;

export function Hours({ axis, width, fits, zone }: { axis: Axis; width: number; fits: Measure; zone: string }) {
  return hoursOf(axis, width, fits("00:00") + 16, zone).map(({ at, text }, index) => (
    <span key={at} style={{ left: `${share(axis, at)}%` }} className={`absolute top-0 whitespace-nowrap tabular-nums ${index ? "-translate-x-1/2" : ""}`}>{text}</span>
  ));
}

const looks: Record<Stretch["look"], string> = { done: "bg-idle text-foreground", now: "bg-running text-background", waits: "bg-warning text-(--on-warning)", stopped: "bg-destructive text-background" };
/** Of a longer name this much has to be seen, or none of it. */
const least = 4;

export function Bars({ bars, axis, width, fits, zone, offline, now, onOpenTask }: { bars: Stretch[]; axis: Axis; width: number; fits: Measure; zone: string; offline: boolean; now: number; onOpenTask: (taskId: string) => void }) {
  return bars.map(({ from, to, look, taskId, title, began = from }) => {
    const left = share(axis, Math.max(from, axis.from)), wide = Math.max(0, share(axis, to) - left), room = wide / 100 * width - 14;
    const name = look === "waits" ? waitingForYou.word : look === "stopped" ? `停住 ${since(new Date(began).toISOString(), now)}` : title;
    const short = name && [...name].length > least ? `${[...name].slice(0, least).join("")}…` : name;
    const said = `${name ?? "回一句话"}，${readTime(began, zone, now)} 到 ${look !== "done" && to >= now ? "现在" : clockTime(to, zone)}`;
    // The thinnest is still seen, also at the very end.
    const bar = { style: { left: `min(${left}%, 100% - 3px)`, width: `max(3px, ${wide}%)` }, title: said, "aria-label": said,
      className: `absolute top-1/2 h-6 -translate-y-1/2 overflow-hidden rounded-md text-left text-caption leading-6 ${looks[offline && look === "now" ? "done" : look]}` };
    const words = short && fits(short) <= room ? <span aria-hidden="true" className="block truncate px-[7px]">{name}</span> : null;
    return taskId ? <button key={from} type="button" {...bar} onClick={() => onOpenTask(taskId)}>{words}</button> : <span key={from} role="img" {...bar}>{words}</span>;
  });
}
