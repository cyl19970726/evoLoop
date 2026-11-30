// The verification ladder (M0 …) of the project's own roadmap: a section of 目标与里程碑 (no longer on 总览, step 4). A project with no
// roadmap has `available:false`: nothing is drawn (that is "none", not an error). A repository that cannot be read is the error: "阶梯读不到".
import * as React from "react";
import { errorText } from "../../shared/api";
import { href } from "../../shared/ui/shared";
import { useLadder } from "./stagesRead";
import { LADDER_UNREADABLE, ladderLines } from "./stagesPresentation";

const muted = "text-caption text-muted-foreground";

function Levels({ projectId, levels }: { projectId: string; levels: NonNullable<ReturnType<typeof useLadder>["data"]>["levels"] }) {
  return <ol className="m-0 flex list-none flex-col gap-1.5 p-0 text-small" data-ladder-levels="">
    {levels.map(level => <li key={level.key} data-ladder-level={level.key} className="flex flex-col gap-0.5">
      <p className="m-0 text-foreground"><span className="font-semibold">{level.key}</span> {level.name} · <span className="text-text-secondary">{ladderLines({ available: true, source: { commit: null }, levels: [level] })[0]!.status}</span></p>
      <p className={`m-0 ${muted}`}>{level.evidenceStages.length
        ? <>供证据的里程碑：{level.evidenceStages.map((stage, index) => <React.Fragment key={stage.id}>{index ? "、" : ""}<a className="text-primary hover:underline" href={`${href(projectId, "journey")}?stage=${stage.id}`} title={stage.shortName}><span className="inline-block max-w-[16rem] truncate align-bottom">{stage.shortName}</span></a></React.Fragment>)}</>
        : "暂无里程碑补这一级"}</p>
    </li>)}
  </ol>;
}

/** The whole ladder as a section of 目标与里程碑 (each milestone's detail lists the levels it fills). Not on 总览 since step 4. */
export function LadderRow({ projectId, enabled }: { projectId: string; enabled: boolean }) {
  const ladder = useLadder(projectId, enabled);
  if (ladder.isPending) return null;
  if (ladder.isError) return <p className={`m-0 ${muted}`} role="status" data-ladder-error="" title={errorText(ladder.error)}>{LADDER_UNREADABLE}</p>;
  const view = ladder.data;
  if (!view?.available) return null;
  const commit = view.source.commit ? `读自路线图 ${view.source.commit.slice(0, 7)}` : "";
  return <section aria-label="验证阶梯" className="flex flex-col gap-2" data-ladder="">
    <h2 className="text-label font-semibold text-foreground">验证阶梯</h2>
    <Levels projectId={projectId} levels={view.levels} />{commit && <p className={`m-0 ${muted}`}>{commit}</p>}
  </section>;
}
