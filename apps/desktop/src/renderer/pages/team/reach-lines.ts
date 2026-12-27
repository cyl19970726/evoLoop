/**
 * Where the lines of who may write to whom run (canvas board 57): the squad's own on the left, its leader beside them, those outside on the right.
 * Each line has a way of its own from end to end: no two of them share a piece of it or an end, for then they would read as one.
 */
import type { Line, Outside, Reach } from "../../../shared/squad";

export const tall = 52, gap = 16, pad = 16;
const step = tall + gap, room = 84, lane = 9;
/** From `x1, y1` to `x2, y2`, level or upright. */
export type Part = readonly [x1: number, y1: number, x2: number, y2: number];
/** `says`: which it is of what is said. `to`: the arrow points right (1) or left (-1). */
export interface Net { says: string; always: boolean; above: boolean; parts: Part[]; tips: Array<{ x: number; y: number; to: 1 | -1 }> }
export interface Layout {
  high: number; /** How wide each of the squad's own is, and those outside. */ wide: number; across: number;
  /** Where the squad ends. */ edge: number; /** Where those outside begin. */ right: number;
  at: Map<string, { x: number; y: number }>; /** The tops of those outside, and which of them each line of `outside` is of. */ outer: number[]; rowOf: number[]; parties: Array<{ who: Outside; lines: Line[] }>; nets: Net[];
}

/** Ends stand apart from those of every other line, as near the wished for as can be. */
function ends() {
  const used: Array<{ y: number; net: string }> = [];
  const free = (y: number, net: string) => Math.min(...used.filter(one => one.net !== net).map(one => Math.abs(one.y - y)), 99);
  const take = (net: string, wished: readonly number[], centre: number, reach = tall / 2 - 6): number => {
    const near = [...wished.filter(y => Math.abs(y - centre) <= reach), ...[0, 8, 8, 16, 16, 4, 4, 12, 12, 20, 20].map((off, n) => centre + (n % 2 ? off : -off))], every = Array.from({ length: reach * 2 + 1 }, (_, n) => centre - reach + n);
    const y = [7, 4].flatMap(apart => near.filter(each => free(each, net) >= apart))[0] ?? every.reduce((best, each) => free(each, net) > free(best, net) ? each : best);
    used.push({ y, net }); return y;
  };
  /** Past somebody who stands in the way, above or below. */
  const pass = (net: string, y: number, side: 1 | -1): number => { let by = y; for (let off = 0; off < 60; off += 1) if (free(y + side * off, net) >= 4) { by = y + side * off; break; } used.push({ y: by, net }); return by; };
  return { take, pass };
}

export function layOut({ among, outside }: Reach, leader: string | null, people: readonly string[], width: number): Layout {
  const parties: Layout["parties"] = [], rowOf: number[] = [];
  for (const line of outside) { const last = parties.at(-1); if (last && JSON.stringify(last.who) === JSON.stringify(line.who)) last.lines.push(line); else parties.push({ who: line.who, lines: [line] }); rowOf.push(parties.length - 1); }
  const beside = leader !== null && people.length > 1, own = beside ? people.filter(name => name !== leader) : people, circles = among.filter(one => "between" in one), single = among.filter(one => "from" in one);
  // With no leader beside them their own lines, one to another, turn inside the frame too.
  const edge = parties.length ? Math.round(width * (beside ? 0.58 : 0.46)) : width, x0 = pad + circles.length * lane, aside = beside || !single.length ? 0 : single.length * lane + 6;
  const wide = beside ? Math.min((edge - x0 - pad - room) / 2, 300) : edge - x0 - pad - aside, xr = x0 + wide, lx = edge - pad - wide, right = edge + room, across = width - right - pad;
  const most = Math.max(own.length, parties.length, 1), high = pad * 2 + most * step - gap, top = (count: number, n: number) => pad + (most - count) * step / 2 + n * step, outer = parties.map((_, n) => top(parties.length, n));
  const at = new Map(own.map((name, n) => [name, { x: x0, y: top(own.length, n) }])); if (beside) at.set(leader, { x: lx, y: top(1, 0) });
  const centre = (name: string) => at.get(name)!.y + tall / 2, ly = beside ? centre(leader) : 0, nets: Net[] = [], sides = ends(), left = ends();
  const net = (says: string, always: boolean, above = false): Net => { const made: Net = { says, always, above, parts: [], tips: [] }; nets.push(made); return made; };
  const level = (one: Net, y: number, a: number, b: number) => { if (a !== b) one.parts.push([Math.min(a, b), y, Math.max(a, b), y]); }, upright = (one: Net, x: number, ys: readonly number[]) => { const low = Math.min(...ys), far = Math.max(...ys); if (low !== far) one.parts.push([x, low, x, far]); };
  const whole = (line: Line) => line.at.length === people.length && people.length > 1;
  // One lane to each line that has to turn.
  const lanes = (from: number, to: number, count: number) => { let nth = 0; const apart = count > 1 ? Math.min(lane, (to - from) / (count - 1)) : 0, first = (from + to - apart * (count - 1)) / 2; return () => first + apart * nth++; };
  const hubs = among.filter(one => "leader" in one), turning = outside.filter(line => !whole(line));
  const inner = beside ? lanes(xr + 14, lx - 14, single.length + hubs.length + turning.filter(line => line.at.some(name => name !== leader)).length) : lanes(xr + 9, edge - 7, single.length), outerLane = lanes(edge + 14, right - 18, turning.length);

  circles.forEach(({ between, always }, n) => {
    const one = net(`circle:${n}`, always), x = pad + n * lane - 3, ys = between.map(name => left.take(one.says, [], centre(name))); upright(one, x, ys); for (const y of ys) level(one, y, x, x0 - 3);
  });
  hubs.forEach(({ at: with_, way, always }, n) => {
    const one = net(`leader:${n}`, always), here = sides.take(one.says, [ly], ly), ys = with_.map(name => sides.take(one.says, [here], centre(name))), x = inner();
    level(one, here, x, lx - 5); upright(one, x, [here, ...ys]); for (const y of ys) { level(one, y, xr + 5, x); if (way !== "in") one.tips.push({ x: xr + 5, y, to: -1 }); }
    if (way !== "out") one.tips.push({ x: lx - 5, y: here, to: 1 });
  });
  outside.forEach((line, k) => {
    const one = net(`outside:${k}`, line.always, line.who.kind === "lead"), row = outer[rowOf[k]!]! + tall / 2, y = sides.take(one.says, [row, ...beside && line.at.includes(leader) ? [ly] : []], row);
    if (line.way !== "in") one.tips.push({ x: right - 5, y, to: 1 });
    if (whole(line)) { level(one, y, edge + 4, right - 5); if (line.way !== "out") one.tips.push({ x: edge + 4, y, to: -1 }); return; }
    const x = outerLane(), turn = beside && line.at.some(name => name !== leader) ? inner() : 0, ys = [y]; level(one, y, x, right - 5);
    const past = new Map<1 | -1, number>();
    for (const name of line.at) {
      const end = (name === leader && beside ? lx + wide : xr) + 5, there = sides.take(one.says, [y], centre(name)); if (line.way !== "out") one.tips.push({ x: end, y: there, to: -1 });
      if (name === leader || !beside || Math.abs(there - ly) > tall / 2 + 3) { level(one, there, end, x); ys.push(there); continue; }
      // The leader stands in the way.
      const side = there < ly ? -1 : 1, by = past.get(side) ?? sides.pass(one.says, ly + side * (tall / 2 + 6), side); past.set(side, by);
      level(one, by, turn, x); upright(one, turn, [by, there]); level(one, there, end, turn); ys.push(by);
    }
    upright(one, x, ys);
  });
  single.forEach(({ from, to }, n) => {
    const one = net(`single:${n}`, true), a = sides.take(one.says, [], centre(from)), b = sides.take(one.says, [], centre(to)), x = inner();
    level(one, a, xr + 5, x); upright(one, x, [a, b]); level(one, b, xr + 5, x); one.tips.push({ x: xr + 5, y: b, to: -1 });
  });
  return { high, wide, across, edge, right, at, outer, rowOf, parties, nets };
}
