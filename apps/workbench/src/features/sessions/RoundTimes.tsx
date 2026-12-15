import { ShortTime } from "../../shared/ui/ShortTime";
import type { SentStarted } from "./roundPresentation";

/** The time of a message line: when it was sent, with when processing began beside it when that is another moment. */
export function RoundTimes({ times }: { times: SentStarted }) {
  const { sent, started } = times;
  if (!sent && !started) return null;
  return <span className="workspace-times" data-sent-at={sent ?? undefined}>
    {sent && <ShortTime at={sent} prefix="发出 " />}
    {started && <>{sent ? " · " : ""}<ShortTime at={started} prefix="开始处理 " /></>}
  </span>;
}
