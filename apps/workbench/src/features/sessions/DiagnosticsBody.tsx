// What the opened 运行环境与诊断 holds, drawn top down. A card that reads after it is drawn grows by an amount nobody can know beforehand (a warning, a
// reason line, the skills a runtime loads), so what can be pressed under it is drawn only once it has its answer: nothing on screen is pushed away
// under a finger. The state lives in the fold's own content: it is kept while the fold closes and starts again the next time it opens.
import type { ReactNode } from "react";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { LoadingState } from "@evoloop/ui";
import { SectionBoundary } from "../../shared/ui/SectionBoundary";
import { answered, useDrawn } from "./diagnosticsOrder";
import { useModelReads } from "./SessionModelControl";
import { useDutyAnswers } from "./UsableMaterials";

export function DiagnosticsBody({ projectId, session, recoveryRead, dutiesRead, environment, trial, materials, below }: {
  projectId: string; session: ObservedSession;
  /** The page's two reads the cards rest on have answered, read or failed. */
  recoveryRead: boolean; dutiesRead: boolean;
  environment: ReactNode; trial: ReactNode;
  /** 它能用的资料; `ready` false draws its heading only. */
  materials(ready: boolean): ReactNode;
  /** The queue and the records. */
  below: ReactNode;
}) {
  // These only watch the reads the two cards make. 运行环境 of an own agent also waits for its recovery, runtime list and model catalogue.
  const own = session.kind === "owned" && session.target.kind === "owned";
  const { sessions, catalog } = useModelReads(projectId, false);
  const environmentDrawn = useDrawn(session.key, dutiesRead && (!own || recoveryRead && answered(sessions) && answered(catalog)));
  const materialsDrawn = useDrawn(session.key, useDutyAnswers(projectId, session, false).every(Boolean) && environmentDrawn);
  return <div className="flex min-w-0 flex-col gap-3 pt-1">
    <SectionBoundary label="运行环境">{environment}</SectionBoundary>
    {environmentDrawn && trial && <SectionBoundary label="试行">{trial}</SectionBoundary>}
    <SectionBoundary label="它能用的资料">{materials(environmentDrawn)}</SectionBoundary>
    {/* Until then their place says that something is still coming: a read that hangs takes its retries before it gives up. */}
    {materialsDrawn ? below : <LoadingState lines={2} label="正在读取下面几项" />}
  </div>;
}
