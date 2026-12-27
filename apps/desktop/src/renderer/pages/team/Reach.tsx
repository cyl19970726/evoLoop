/**
 * Who of a squad may write to whom (canvas board 57), drawn: its own in the frame, the leader beside the others, and on the right those outside whom it
 * can reach. A whole line: at any time; a broken one: only inside a Task they share. Where there is no room for lines the same is there in words.
 */
import type { ReactNode } from "react";
import type { Among, Line, Outside, Reach } from "../../../shared/squad";
import { useTrack } from "./Track";

/** `body`: the face and the name, or the name alone. `under`: what stands below the name. */
export interface Node { body: ReactNode; under: ReactNode; faceless?: boolean }
const tall = 52, gap = 16, pad = 16, step = tall + gap;
const lineWords = ({ at, way, always }: Line, all: number, nameOf: (name: string) => string): string => {
  const whom = at.length === all && all > 1 ? "全组" : at.map(nameOf).join("、");
  return (way === "both" ? `跟${whom}` : way === "in" ? `能写给${whom}` : `${whom}能写给它`) + (always ? "，随时" : "，同一件任务里");
};
const amongWords = (one: Among, nameOf: (name: string) => string): string => "between" in one ? `${one.between.map(nameOf).join("、")}${one.always ? "随时能互相说" : "在同一件任务里能互相说"}` : `${nameOf(one.from)}能写给${nameOf(one.to)}`;

/** The point of an arrow, to the right or to the left. */
const tip = (x: number, y: number, to: 1 | -1) => `M${x - 4 * to} ${y - 3.5}L${x} ${y}L${x - 4 * to} ${y + 3.5}`;
interface Drawn { d: string; tips: string; always: boolean; look: string }
const plain = "text-text-secondary", upward = "text-(--running)";

const Inner = ({ body, under, faceless }: Node) => <div className="flex w-full min-w-0 flex-col items-start leading-[1.35]">{body}<span title={typeof under === "string" ? under : undefined} className={`w-full truncate text-label text-text-secondary ${faceless ? "" : "pl-[34px]"}`}>{under}</span></div>;

export const broken = ({ among, outside }: Reach): boolean => outside.some(line => !line.always) || among.some(one => "between" in one && !one.always);
export const Legend = () => (
  <span className="flex items-center gap-4 text-label text-text-secondary">
    {([["随时", undefined], ["同一件任务里", "4 4"]] as const).map(([words, dashes]) => <span key={words} className="flex items-center gap-1.5"><svg viewBox="0 0 24 4" aria-hidden="true" className="h-1 w-6"><path d="M1 2H23" stroke="currentColor" strokeWidth="1.3" strokeDasharray={dashes} /></svg>{words}</span>)}
  </span>
);

export function ReachMap({ reach: { among, outside }, leader, people, isAbove, nodeOf, outsideOf, nameOf }: { reach: Reach; /** By name of the file, as all here. */ leader: string | null; /** The leader first. */ people: string[]; isAbove: (who: Outside) => boolean;
  nodeOf: (name: string) => Node; outsideOf: (who: Outside, words: string) => Node; nameOf: (name: string) => string }) {
  const [box, width] = useTrack();
  // One line of the list for each outside, with all that goes on between it and the squad.
  const parties: Array<{ who: Outside; lines: Line[] }> = [];
  for (const line of outside) { const last = parties.at(-1); if (last && JSON.stringify(last.who) === JSON.stringify(line.who)) last.lines.push(line); else parties.push({ who: line.who, lines: [line] }); }
  const outer = parties.map(({ who, lines }) => ({ who, lines, node: outsideOf(who, lines.map(line => lineWords(line, people.length, nameOf)).join("；")) }));
  const others = people.filter(name => name !== leader), said = among.map(one => amongWords(one, nameOf));
  const frame = "rounded-lg border border-line-strong bg-card";
  // Nothing but a list of equals has no lines to follow either.
  if (width < 640 || !leader && !outer.length) return (
    <div ref={box} className={`flex flex-col gap-3 px-4 py-3.5 ${frame}`}>
      {width > 0 && <>
        <ul className="flex flex-wrap gap-x-6 gap-y-3">{people.map(name => <li key={name} className="min-w-0"><Inner {...nodeOf(name)} /></li>)}</ul>
        {said.length > 0 && <p className="text-label text-text-secondary">{said.join("；")}</p>}
        {outer.length > 0 && <ul className="flex flex-col gap-3 border-t border-border pt-3">{outer.map(({ node }, n) => <li key={n}><Inner {...node} /></li>)}</ul>}
      </>}
    </div>
  );

  const groups = among.flatMap(one => "between" in one ? [{ names: one.between.filter(name => name !== leader), always: one.always }] : []).filter(group => group.names.length > 1);
  const beside = leader !== null && others.length > 0, edge = outer.length ? Math.round(width * (beside ? 0.58 : 0.46)) : width, x0 = pad + groups.length * 9;
  const wide = beside ? Math.min((edge - x0 - pad - 84) / 2, 300) : edge - x0 - pad, xr = x0 + wide, lx = beside ? edge - pad - wide : x0, most = Math.max(others.length, outer.length, 1), high = pad * 2 + most * step - gap;
  const top = (count: number, n: number) => pad + (most - count) * step / 2 + n * step, centre = (count: number, n: number) => top(count, n) + tall / 2;
  const own = beside ? others : people, at = new Map(own.map((name, n) => [name, centre(own.length, n)])), ly = centre(1, 0), drawn: Drawn[] = [];
  if (beside) for (const one of among) {
    const pairs = "between" in one ? one.between.includes(leader) ? one.between.filter(name => name !== leader).map(name => ({ name, up: true, down: true, always: one.always })) : [] : one.from === leader ? [{ name: one.to, up: false, down: true, always: true }] : one.to === leader ? [{ name: one.from, up: true, down: false, always: true }] : [];
    for (const { name, up, down, always } of pairs) { const y = at.get(name)!, mid = (xr + lx) / 2 - (always ? 0 : 8); drawn.push({ d: `M${xr + 5} ${y}H${mid}V${ly}H${lx - 5}`, tips: (up ? tip(lx - 5, ly, 1) : "") + (down ? tip(xr + 5, y, -1) : ""), always, look: plain }); }
  }
  groups.forEach(({ names, always }, n) => { const x = pad + n * 9 - 3, ys = names.map(name => at.get(name)!).sort((a, b) => a - b); drawn.push({ d: `M${x} ${ys[0]}V${ys.at(-1)}${ys.map(y => `M${x} ${y}H${x0 - 3}`).join("")}`, tips: "", always, look: plain }); });
  for (const one of among) if ("from" in one && one.from !== leader && one.to !== leader) { const from = at.get(one.from)!, to = at.get(one.to)!, x = xr + 16; drawn.push({ d: `M${xr + 5} ${from - 8}H${x}V${to - 8}H${xr + 5}`, tips: tip(xr + 5, to - 8, -1), always: true, look: plain }); }
  const x3 = edge + (outer.length ? 84 : 0), all = outer.flatMap(({ who, lines }, n) => lines.map(line => ({ line, y: centre(outer.length, n), look: isAbove(who) ? upward : plain }))), room = Math.min(9, 56 / Math.max(1, all.length));
  const toLeader = all.filter(({ line }) => line.at.length < people.length && leader !== null && line.at.includes(leader)).length; let nth = 0;
  all.forEach(({ line, y, look }, k) => {
    const x = edge + 14 + k * room, inward = line.way !== "out", tipOut = line.way === "in" ? "" : tip(x3 - 5, y, 1);
    if (line.at.length === people.length && people.length > 1) { drawn.push({ d: `M${x3 - 5} ${y}H${edge + 4}`, tips: tipOut + (inward ? tip(edge + 4, y, -1) : ""), always: line.always, look }); return; }
    for (const name of line.at) {
      if (name === leader && beside) { const to = ly + (nth++ - (toLeader - 1) / 2) * Math.min(9, 36 / toLeader), end = lx + wide + 5; drawn.push({ d: `M${x3 - 5} ${y}H${x}V${to}H${end}`, tips: tipOut + (inward ? tip(end, to, -1) : ""), always: line.always, look }); continue; }
      // Around the leader, where that stands in the way.
      const to = at.get(name)! + (beside ? 14 : 0), under = beside && Math.abs(to - ly) < tall / 2 + 6, by = ly + (to < ly ? -1 : 1) * (tall / 2 + 8), last = (xr + lx) / 2 + 12;
      drawn.push({ d: under ? `M${x3 - 5} ${y}H${x}V${by}H${last}V${to}H${xr + 5}` : `M${x3 - 5} ${y}H${x}V${to}H${xr + 5}`, tips: tipOut + (inward ? tip(xr + 5, to, -1) : ""), always: line.always, look });
    }
  });
  const node = (key: string, x: number, y: number, across: number, inner: Node, strong = false) => <li key={key} style={{ left: x, top: y, width: across, height: tall }} className={`absolute flex items-center rounded-md border bg-raised px-3 ${strong ? "border-(--role-green)" : "border-line-strong"}`}><Inner {...inner} /></li>;
  return (
    <div ref={box} className="relative" style={{ height: high }}>
      <div aria-hidden="true" className={`absolute inset-0 ${frame}`} />
      {outer.length > 0 && <div aria-hidden="true" style={{ width: edge - 6 }} className="absolute inset-y-1.5 left-1.5 rounded-md border border-dashed border-line-strong" />}
      <svg aria-hidden="true" width={width} height={high} className="absolute inset-0">
        {drawn.map(({ d, tips, always, look }, n) => <g key={n} className={look} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><path d={d} strokeDasharray={always ? undefined : "4 4"} />{tips && <path d={tips} />}</g>)}
      </svg>
      <ul>
        {beside && node(leader, lx, top(1, 0), wide, nodeOf(leader), true)}
        {own.map((name, n) => node(name, x0, top(own.length, n), wide, nodeOf(name), name === leader))}
        {outer.map(({ node: inner }, n) => node(`outside:${n}`, x3, top(outer.length, n), width - x3 - pad, inner))}
      </ul>
      {said.length > 0 && <p className="sr-only">{said.join("；")}</p>}
    </div>
  );
}
