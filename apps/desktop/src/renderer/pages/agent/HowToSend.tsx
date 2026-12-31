/** The two ways to say something while it is busy, always out beside the send button, and which one was chosen last. */
import { useCallback, useEffect, useState } from "react";
import { ask, useSpace } from "../../data/hooks";
import { litAmong, rememberedWay, shortNames, wayNames, type Way } from "./ways";

const icons: Record<Way, string> = { interject: "M3 17h18M12 3v9m-4-3.5 4 4 4-4", queue: "M3 17h9M18 5v9m-4-3.5 4 4 4-4" };
export function WayIcon({ way, size = 16, className = "" }: { way: Way; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" className={`flex-none ${className}`}>
      <path d={icons[way]} />
    </svg>
  );
}

/** What was chosen last, one for both kinds of page, kept on this computer. */
const chosen = new Map<string, Way>();
export function useWay(): [Way, (next: Way) => void] {
  const { id: spaceId } = useSpace();
  const [way, setWay] = useState<Way>(() => chosen.get(spaceId) ?? "interject");
  useEffect(() => {
    if (chosen.has(spaceId)) { setWay(chosen.get(spaceId)!); return; }
    let gone = false;
    void ask("place.read", { spaceId, page: "composer" }).then(reply => {
      // Chosen while it was being read: what the person just did stands.
      if (gone || chosen.has(spaceId)) return;
      const read = rememberedWay(reply.ok ? reply.value.text : null);
      chosen.set(spaceId, read);
      setWay(read);
    });
    return () => { gone = true; };
  }, [spaceId]);
  const choose = useCallback((next: Way) => {
    chosen.set(spaceId, next);
    setWay(next);
    void ask("place.write", { spaceId, page: "composer", text: next });
  }, [spaceId]);
  return [way, choose];
}

/**
 * `ways`: those that can be said now. `coming`: whether words can go in is not known yet, so the room for that way is left, and it shows when the
 * answer does. The names stay as long as their own line, with stop and send, has room for them: who answers takes the line above first. Only
 * narrower than that is each said in a word of its own, without sign or key: those two alone do not tell the ways apart, and both are still shown
 * to whoever points at one. The widths are those of the box inside its padding.
 */
export function HowToSend({ ways, coming, chosen: kept, choose }: { ways: readonly Way[]; coming: boolean; chosen: Way; choose: (next: Way) => void }) {
  const lit = litAmong(ways, kept), two = ways.length === 2 || coming;
  const shown: Way[] = coming ? ["interject", "queue"] : [...ways];
  const room = two ? { whole: "@max-[24.5rem]:hidden", short: "hidden @max-[24.5rem]:inline" } : { whole: "@max-[18.5rem]:hidden", short: "hidden @max-[18.5rem]:inline" };
  return (
    <div role="radiogroup" aria-label="怎么发" className="-my-px flex flex-none items-center rounded-md border border-line-strong">
      {shown.map(way => {
        const hidden = coming && way === "interject", on = !hidden && way === lit;
        return (
          <button key={way} type="button" role="radio" aria-checked={on} aria-label={wayNames[way]} title={`${wayNames[way]} ${on ? "⏎" : "⌘⏎"}`} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined}
            // The writing goes on in the box.
            onMouseDown={event => event.preventDefault()} onClick={() => { if (ways.length === 2) choose(way); }}
            className={`flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-label transition-opacity duration-150 ${on ? "bg-line-strong text-foreground" : "text-text-secondary hover:bg-selected"} ${hidden ? "invisible opacity-0" : "opacity-100"}`}>
            <WayIcon way={way} className={room.whole} />
            <span className={room.whole}>{wayNames[way]}</span>
            <span className={room.short}>{shortNames[way]}</span>
            <kbd className={`font-sans text-caption font-semibold text-text-secondary ${room.whole}`}>{on ? "⏎" : "⌘⏎"}</kbd>
          </button>
        );
      })}
    </div>
  );
}
