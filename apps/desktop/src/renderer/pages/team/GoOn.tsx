/** What can be done about a stop, under why it stands: the button there is on 今天, only where pressing it does something; else what it waits for, in the words of 今天. */
import type { ChatTarget } from "../../../shared/bridge";
import { ReleaseInCard } from "../agent/Release";
import { standing, useSetGoing } from "../today/Stopped";
import type { Stop } from "../today/useStops";

function Press({ stop, chat }: { stop: Stop; chat: ChatTarget }) {
  const { hold } = useSetGoing(stop, chat);
  return hold && <ReleaseInCard hold={hold} />;
}

/** What stopped it is said above, and nobody is told to press what is not there. */
export function notFromHere(stop: Pick<Stop, "state" | "why" | "cause">): string | null {
  const why = stop.why?.replace(/^它停住了[：，。]?/u, "") || null, words = stop.cause;
  if (stop.state === null) return words ? null : standing({ ...stop, why: null });
  if (stop.state === "outdated" || stop.state === "unpermitted") return standing({ ...stop, why: null, cause: null });
  return stop.state === "ready" || !why || why.includes("要你点") || why.replace(/。$/u, "") === words ? null : why;
}

export function GoOn({ stop }: { stop: Stop }) {
  if (stop.state === "ready" && stop.member.chat) return <Press stop={stop} chat={stop.member.chat} />;
  const words = notFromHere(stop);
  return words && <p className="text-text-secondary">{words}</p>;
}
