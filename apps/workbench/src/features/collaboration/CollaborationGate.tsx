// The old address of 协作回执 (`/collaboration`). The page itself is drawn only where the deployment has the sync switched on
// (shared/collaborationSwitch.ts). Elsewhere the address still opens, and says in plain words that there is nothing to read here.
import { lazy, type ComponentProps, type ReactNode } from "react";
import { Button, EmptyState, ErrorState, LoadingState, cn } from "@evoloop/ui";
import { useCollaborationSwitch } from "../../shared/collaborationSwitch";
import { href } from "../../shared/ui/shared";
import type { CollaborationPanel } from "./CollaborationPanel";
import { pageWidth } from "../../shared/ui/pageBlocks";

// The page itself is loaded only where it is drawn.
const Panel = lazy(() => import("./CollaborationPanel").then(module => ({ default: module.CollaborationPanel })));

export const collaborationOffTitle = "这个部署没有开启任务的外部同步";
export const collaborationOffReason = "所以这里没有回执可看。项目里的任务、文档和使用记录照常可用。";

export function CollaborationGate({ projectId, children }: { projectId: string; children: ReactNode }) {
  const { state, reread, rereading } = useCollaborationSwitch(projectId, true);
  if (state === "on") return <>{children}</>;
  return <div data-ui="" data-collaboration-gate={state} className={cn(pageWidth, "flex flex-col gap-5 px-4 py-5 compact:px-8 compact:py-7")}>
    <h1 tabIndex={-1} className="text-title font-semibold text-foreground outline-none">协作回执</h1>
    {state === "reading" ? <LoadingState lines={2} label="正在读取这个部署开了哪些能力" />
      : state === "off" ? <EmptyState title={collaborationOffTitle} reason={collaborationOffReason}
        action={<Button asChild><a href={href(projectId, "overview")}>回到今天</a></Button>} />
      : <ErrorState title="现在无法判断这一页有没有内容" happened="这个部署开了哪些能力，这次没有读到。" next="可以重新读取；项目里的任务、文档和使用记录不受影响。"
        action={<Button size="compact" variant="ghost" onClick={reread} disabled={rereading}>重新读取</Button>} />}
  </div>;
}

/** What the address `/collaboration` shows (app/App.tsx loads this in the page's place): the page where the sync is on, the notice elsewhere. */
export function CollaborationRoute(props: ComponentProps<typeof CollaborationPanel>) {
  return <CollaborationGate projectId={props.context.projectId}><Panel {...props} /></CollaborationGate>;
}
