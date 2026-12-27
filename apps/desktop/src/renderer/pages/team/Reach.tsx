/**
 * Who of a squad may write to whom (canvas board 57), drawn: its own in the frame, the leader beside the others, and on the right those outside whom it
 * can reach. A whole line: at any time; a broken one: only inside a Task they share. Where there is no room for lines the same is there in words.
 */
import type { ReactNode } from "react";
import type { Among, Between, Outside, Reach } from "../../../shared/squad";
import { layOut, tall } from "./reach-lines";
import { useTrack } from "./Track";

/** `body`: the face and the name, or the name alone. `under`: what stands below the name. */
export interface Node { body: ReactNode; under: ReactNode }
const lineWords = ({ at, way, always }: { at: string[] } & Between, all: number, nameOf: (name: string) => string): string => {
  const whom = at.length === all && all > 1 ? "全组" : at.map(nameOf).join("、");
  return (way === "both" ? `跟${whom}` : way === "in" ? `能写给${whom}` : `${whom}能写给它`) + (always ? "，随时" : "，同一件任务里");
};
const amongWords = (one: Among, nameOf: (name: string) => string): string => {
  const some = (names: readonly string[]) => names.map(nameOf).join("、"), each = (always: boolean) => always ? "随时能互相说" : "在同一件任务里能互相说";
  if ("between" in one) return some(one.between) + each(one.always);
  if ("from" in one) return `${nameOf(one.from)}能写给${nameOf(one.to)}`;
  return one.way === "both" ? `${nameOf(one.leader)}跟${some(one.at)}${each(one.always)}` : one.way === "out" ? `${nameOf(one.leader)}能写给${some(one.at)}` : `${some(one.at)}能写给${nameOf(one.leader)}`;
};

/** The point of an arrow, to the right or to the left. */
const tip = (x: number, y: number, to: 1 | -1) => `M${x - 4 * to} ${y - 3.5}L${x} ${y}L${x - 4 * to} ${y + 3.5}`;

/** `whole`: there is no line beside it that says the same, so all of it has to be there to be read. */
const Inner = ({ body, under, whole = false }: Node & { whole?: boolean }) => <div className="flex w-full min-w-0 flex-col items-start leading-[1.35]">{body}<span title={typeof under === "string" ? under : undefined} className={`w-full pl-[34px] text-label text-text-secondary ${whole ? "" : "truncate"}`}>{under}</span></div>;

export const broken = ({ among, outside }: Reach): boolean => outside.some(line => !line.always) || among.some(one => "always" in one && !one.always);
export const Legend = () => (
  <span className="flex items-center gap-4 text-label text-text-secondary">
    {([["随时", undefined], ["同一件任务里", "4 4"]] as const).map(([words, dashes]) => <span key={words} className="flex items-center gap-1.5"><svg viewBox="0 0 24 4" aria-hidden="true" className="h-1 w-6"><path d="M1 2H23" stroke="currentColor" strokeWidth="1.3" strokeDasharray={dashes} /></svg>{words}</span>)}
  </span>
);

export function ReachMap({ reach, leader, people, nodeOf, outsideOf, nameOf }: { reach: Reach; /** By name of the file, as all here. */ leader: string | null; /** The leader first. */ people: string[];
  nodeOf: (name: string) => Node; outsideOf: (who: Outside, words: string) => Node; nameOf: (name: string) => string }) {
  const [box, width] = useTrack(), map = layOut(reach, leader, people, width), said = reach.among.map(one => amongWords(one, nameOf));
  const outer = map.parties.map(({ who, lines }) => outsideOf(who, lines.map(line => lineWords(line, people.length, nameOf)).join("；"))), frame = "rounded-lg border border-line-strong bg-card";
  // Nothing but a list of equals has no lines to follow either.
  if (width < 640 || !leader && !outer.length) return (
    <div ref={box} className={`flex flex-col gap-3 px-4 py-3.5 ${frame}`}>
      {width > 0 && <>
        <ul className="flex flex-wrap gap-x-6 gap-y-3">{people.map(name => <li key={name} className="min-w-0"><Inner {...nodeOf(name)} /></li>)}</ul>
        {said.length > 0 && <p className="text-label text-text-secondary">{said.join("；")}</p>}
        {outer.length > 0 && <ul className="flex flex-col gap-3 border-t border-border pt-3">{outer.map((node, n) => <li key={n}><Inner whole {...node} /></li>)}</ul>}
      </>}
    </div>
  );
  const node = (key: string, x: number, y: number, across: number, inner: Node, strong = false) => <li key={key} style={{ left: x, top: y, width: across, height: tall }} className={`absolute flex items-center rounded-md border bg-raised px-3 ${strong ? "border-(--role-green)" : "border-line-strong"}`}><Inner {...inner} /></li>;
  return (
    <div ref={box} className="relative" style={{ height: map.high }}>
      <div aria-hidden="true" className={`absolute inset-0 ${frame}`} />
      {outer.length > 0 && <div aria-hidden="true" style={{ width: map.edge - 6 }} className="absolute inset-y-1.5 left-1.5 rounded-md border border-dashed border-line-strong" />}
      <svg aria-hidden="true" width={width} height={map.high} className="absolute inset-0">
        {map.nets.map(({ says, parts, tips, always, above }) => <g key={says} className={above ? "text-(--running)" : "text-text-secondary"} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d={parts.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join("")} strokeDasharray={always ? undefined : "4 4"} />{tips.length > 0 && <path d={tips.map(({ x, y, to }) => tip(x, y, to)).join("")} />}</g>)}
      </svg>
      <ul>
        {people.map(name => { const { x, y } = map.at.get(name)!; return node(name, x, y, map.wide, nodeOf(name), name === leader); })}
        {outer.map((inner, n) => node(`outside:${n}`, map.right, map.outer[n]!, map.across, inner))}
      </ul>
      {said.length > 0 && <p className="sr-only">{said.join("；")}</p>}
    </div>
  );
}
