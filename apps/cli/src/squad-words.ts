// What the squads of a team file mean, said for the person who reads the plan: who leads whom, what the leader may decide, and what reaches
// whom and when. Worked out from the file alone, so it reads the same offline and against the project.
import { leadersGetNothing, ledSquads, squadDecides, squadUp, type SquadRight, type Team } from "@evoloop/contracts/team-spec";

const rights: Record<SquadRight, string> = { assign: "开工、派给组里的人、收回", rework: "退回重做", close: "把试过的关掉" };
const span = (value: string) => value.endsWith("h") ? `${value.slice(0, -1)} 小时` : `${value.slice(0, -1)} 分钟`;

/**
 * One line or more per squad, then who is in none. Empty for a team without squads: its plan reads as it always did. `packets`: whether the project's
 * notices travel in packets; left out, that cannot be seen from here.
 */
export function squadWords(team: Team | null | undefined, packets?: boolean): string[] {
  if (!team?.squads) return [];
  const top = team.notices?.to, lines: string[] = [];
  for (const s of team.squads) {
    const title = s.title ? `${s.title}（${s.name}）` : s.name, others = s.members.filter(m => m !== s.lead), up = squadUp(s);
    if (!up) { lines.push(`${title}：${others.join("、")}。没有组长，只是归在一起看，谁能找谁、通知到谁都不变。`); continue; }
    const may = squadDecides(s);
    lines.push(`${title}：${s.lead} 带 ${others.join("、") || "（还没有组员）"}。`,
      `${title}，${s.lead} 能定的，只对本组的任务：${may.map(r => rights[r]).join("；") || "没有，只收通知"}。`,
      `${title}，先到 ${s.lead}：派活和交活，4 小时没管就告诉 ${top}；卡住，${span(up.stuck)}没管就告诉 ${top}；又没过，${up.again === "daily" ? `4 小时没管就告诉 ${top}` : `${span(up.again)}没管就告诉 ${top}`}；真用过，${up.done === "now" ? `马上也告诉 ${top}` : `不另外告诉 ${top}，每天办成的看 work squads --day`}。`,
      `${title}，直接到 ${top}：组长修不了的（排队停了、定时停了、会话连着失败、没人能试），审的人写了要使用者定的，${s.lead} 自己手里的活。花钱和退不回去的照旧走“等你决定”。`,
      `${title}，自动就能互相发消息，不能插话：${s.lead} 和每个组员、和 ${top}、和别的组长，随时；组员之间，在同一件任务里。`);
  }
  const placed = new Set(team.squads.flatMap(s => [...(s.lead === undefined ? [] : [s.lead]), ...s.members]));
  const rest = team.members.map(m => m.name).filter(n => !placed.has(n) && n !== top);
  if (rest.length) lines.push(`不在组里的：${rest.join("、")}。照旧。`);
  if (ledSquads(team).length && packets !== true)
    lines.push(packets === false ? leadersGetNothing(top!) : "组长要开着通知包才收得到。这里看不到开没开，project plan 会说。");
  return lines;
}
