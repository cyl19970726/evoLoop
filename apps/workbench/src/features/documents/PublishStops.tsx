// What publishing a document stops: the service records a pending review on every task in progress that holds the document as a basis (core
// document.publish), and none of them starts until that is decided. Said in the publish form before, and in its place after.
import type { DocumentTaskReference } from "@evoloop/contracts";
import { href } from "../../shared/routes";
import type { ReturnFrom } from "../../shared/returnLink";
import { taskLinkFrom } from "./taskLinks";

export const stoppedByPublishing = (tasks: readonly DocumentTaskReference[]): DocumentTaskReference[] =>
  tasks.filter(task => task.state === "in_progress" && task.relations.includes("basis"));

/** `published`: how many the service says this publication stopped, or null while it has not been sent. */
export function PublishStops({ projectId, from, read, failed, published }: {
  projectId: string; from?: ReturnFrom | null | undefined; read: { tasks: DocumentTaskReference[]; partial: boolean } | undefined;
  failed: boolean; published: number | null;
}) {
  const stopped = stoppedByPublishing(read?.tasks ?? []);
  const whole = !!read && !read.partial && !failed;
  const said = published !== null ? published > 0 ? `这次发布让 ${published} 件进行中的任务停下等复核` : ""
    : !whole ? !read && !failed ? "还在读引用它的任务，发布可能让进行中的任务停下等复核" : "引用它的任务没读全：发布可能让进行中的任务停下等复核"
      : stopped.length ? `发布以后，这 ${stopped.length} 件进行中的任务会停下等复核` : "";
  if (!said) return null;
  // After publishing only the service knows which tasks it stopped: the page's list is offered as those only when it adds up to that number.
  const listed = published === null || whole && stopped.length === published ? stopped : [];
  return <div className="flex flex-col gap-1 text-small text-foreground" data-publish-stops="">
    <p className="m-0">{said}{listed.length ? "：" : "。"}</p>
    {listed.length > 0 && <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{listed.map(task => <li key={task.id}>
      <a href={from ? taskLinkFrom(projectId, task.id, from) : href(projectId, "task", task.id)} className="text-primary [overflow-wrap:anywhere] hover:underline">{task.title}</a>
    </li>)}</ul>}
  </div>;
}
