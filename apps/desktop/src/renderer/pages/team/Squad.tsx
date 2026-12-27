/**
 * 团队 · 成员 · 组织 · one squad (canvas board 57): who in it may write to whom, whom its things go to first and when, how far up went what was said today, and
 * what its leader may decide. The last two of a leader are there only where it has one. How many of each kind there were is counted by nothing, and not drawn.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import type { HeardRow, TeamFile } from "../../../shared/heard";
import { peopleOf, reachOf, rulesOf, type Outside, type Rule } from "../../../shared/squad";
import type { TeamMember } from "../../../shared/team";
import { Face } from "./Face";
import { broken, Legend, ReachMap, type Node } from "./Reach";

const what: Record<Rule["key"], readonly string[]> = { work: ["派活、交活"], stuck: ["卡住了"], again: ["又没过，换做法"], raised: ["组里定不了的"], used: ["真用过了"], above: ["组长修不了的：排队停了、会话起不来、没人能试"],
  yours: ["新开销、付款代码", "新页面", "退不回去的", "新的组和岗位", "第一次对外发", "改规矩、放宽检查"] };
const rights = [["assign", "派给谁、先做哪件"], ["rework", "退回重做，换个人做"], ["close", "试过的，关掉"]] as const;
const Title = ({ children, more }: { children: ReactNode; more?: ReactNode }) => <div className="flex min-h-8 flex-wrap items-center gap-x-4"><h2 className="text-[15px] font-semibold">{children}</h2>{more && <span className="ml-auto">{more}</span>}</div>;

function When({ at, who }: { at: string | null; who: string }) {
  if (!at) return <span role="img" aria-label={`不告诉${who}`} className="block h-px w-3.5 bg-line-strong" />;
  return <span className={`inline-block whitespace-nowrap rounded-[5px] border px-2.5 py-0.5 text-label ${at === "马上" ? "border-(--running)" : "border-warning text-warning"}`}>{at}</span>;
}

function Bar({ name, count, most, look }: { name: string; count: number; most: number; look: string }) {
  return (
    <li className="flex items-center gap-3">
      <span className="w-[76px] flex-none truncate">{name}</span>
      <span aria-hidden="true" className="h-3.5 flex-1 overflow-hidden rounded-sm bg-selected"><span style={{ width: `max(${count ? 3 : 0}px, ${count / most * 100}%)` }} className={`block h-full rounded-sm ${look}`} /></span>
      <span className="w-14 flex-none text-right tabular-nums">{count} 条</span>
    </li>
  );
}

export function Squad({ squad, file, members, me, lead, said, asked, faceOf, seatOf, onBack }: { squad: TeamFile["squads"][number]; file: TeamFile; members: readonly TeamMember[]; /** This person's identity. */ me: string; lead: TeamMember | null;
  /** What it said today. Null: not read to its end. */ said: HeardRow | null; /** Whether what came to the person was read. */ asked: boolean;
  /** The face and the name of one, by the name in the file, and what it is at. */ faceOf: (name: string) => Node; seatOf: (name: string) => TeamMember | undefined; onBack: () => void }) {
  const people = peopleOf(squad, members, file), leader = squad.lead && people.includes(squad.lead) ? squad.lead : null, reach = reachOf(squad, members, file, me), written = reach.among.length + reach.outside.length > 0, above = lead?.name ?? "统筹";
  const back = useRef<HTMLButtonElement>(null); useEffect(() => { if (document.activeElement === document.body) back.current?.focus({ preventScroll: true }); }, []);
  const nameOf = (name: string) => seatOf(name)?.name ?? name, ledBy = (name: string) => file.squads.find(each => each.lead === name && each.name !== squad.name);
  const outsideOf = (who: Outside, words: string): Node => {
    if (who.kind === "one") { const led = ledBy(who.name); return { body: faceOf(who.name).body, under: led ? `${led.title}组长，${words}` : words }; }
    const other = who.kind === "squad" ? file.squads.find(each => each.name === who.name) : null;
    return other ? { body: <span className="flex min-w-0 max-w-full items-center gap-2"><Face id={other.name} name={other.title} /><b title={other.title} className="truncate font-semibold">{other.title}</b></span>, under: words } : { body: <b className="flex h-[26px] items-center font-semibold">你</b>, under: words, faceless: true };
  };
  const counts = said ? [["组里", said.own, "bg-(--role-green)"], ...said.others ? [["别的组", said.others, "bg-idle"] as const] : [], [`到${above}`, said.lead, "bg-running"], ...asked ? [["到你", said.you, "bg-warning"] as const] : []] as const : [], most = Math.max(...counts.map(([, count]) => count), 0);
  return (
    <div className="@container flex flex-col gap-3.5">
      <nav aria-label="在哪" className="flex min-h-9 items-center gap-2"><button ref={back} type="button" onClick={onBack} className="rounded-sm text-text-secondary hover:text-foreground hover:underline">组织</button><span aria-hidden="true" className="text-muted-foreground">/</span><h1 className="min-w-0 truncate text-[17px] font-semibold">{squad.title}</h1></nav>
      <section aria-label={written ? "谁能找谁" : "谁在里面"}>
        <Title more={written && (broken(reach) || !leader) && <span className="flex items-center gap-4 text-label text-text-secondary">{broken(reach) && <Legend />}{!leader && <span>{above}直接管</span>}</span>}>{written ? "谁能找谁" : "谁在里面"}</Title>
        {written ? <ReachMap reach={reach} leader={leader} people={people} isAbove={who => who.kind === "one" && !!seatOf(who.name)?.lead} nameOf={nameOf} outsideOf={outsideOf}
            nodeOf={name => { const { body, under } = faceOf(name); return { body, under: name === leader ? <>组长{under && <>，{under}</>}</> : under }; }} />
          : <ul className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-lg border border-line-strong bg-card px-4 py-3.5">{people.map(name => { const { body, under } = faceOf(name); return <li key={name} className="flex min-w-0 items-center gap-2.5">{body}<span className="text-label text-text-secondary">{name === leader ? "组长" : under}</span></li>; })}
              {!leader && <li className="ml-auto text-label text-text-secondary">{above}直接管</li>}</ul>}
      </section>
      <div className={leader ? "grid gap-x-5 gap-y-3.5 @[860px]:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]" : "contents"}>
        {leader && squad.up && (
          <section aria-label="什么事，到谁那里">
            <Title>什么事，到谁那里</Title>
            <div className="overflow-x-auto rounded-lg border border-line-strong bg-card">
              <table className="w-full border-collapse text-left">
                <thead><tr className="h-9 text-label text-text-secondary"><th scope="col" className="px-4 font-normal">什么事</th>{["组长", above, "你"].map(name => <th key={name} scope="col" className="px-3 font-normal">{name}</th>)}</tr></thead>
                <tbody>{rulesOf(squad.up).map(rule => (
                  <tr key={rule.key} className="h-[42px] border-t border-border">
                    <th scope="row" className="px-4 py-2 font-semibold">{what[rule.key].length > 1 ? <span className="grid w-fit grid-cols-1 gap-x-5 gap-y-1 @[560px]:grid-cols-2">{what[rule.key].map(one => <span key={one}>{one}</span>)}</span> : what[rule.key][0]}</th>
                    {([["组长", rule.lead], [above, rule.above], ["你", rule.you]] as const).map(([who, at]) => <td key={who} className="px-3"><When at={at} who={who} /></td>)}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        )}
        {(leader || most > 0) && (
          <div className="flex min-w-0 flex-col gap-3.5">
            {most > 0 && <section aria-label="今天的消息停在哪"><Title>今天的消息停在哪</Title><ul className="flex flex-col gap-3.5 rounded-lg border border-line-strong bg-card px-4 py-4">{counts.map(([name, count, look]) => <Bar key={name} name={name} count={count} most={most} look={look} />)}</ul></section>}
            {leader && <section aria-label="组长自己能定"><Title>组长自己能定</Title><ul className="rounded-lg border border-line-strong bg-card px-4">{[...rights.map(([right, words]) => ({ words, may: squad.decides.includes(right) })), { words: "加人、花钱、放宽检查", may: false }].map(({ words, may }) => (
              <li key={words} className="flex min-h-[38px] items-center gap-3 border-t border-border first:border-t-0">{may ? <Check size={15} role="img" aria-label="能" className="flex-none text-(--role-green)" /> : <X size={15} role="img" aria-label="不能" className="flex-none text-destructive" />}{words}</li>))}</ul></section>}
          </div>
        )}
      </div>
    </div>
  );
}
