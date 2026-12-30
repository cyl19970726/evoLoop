/** Who answers, as the box says it: the engine's mark, the model, how hard it thinks. It changes none of them, so it does not look like a button. */
import { effortSaid, engineNames, type Engine } from "./who";

export function EngineMark({ engine }: { engine: Engine }) {
  return <span className="flex h-6 flex-none items-center rounded-md bg-line-strong px-[7px] text-label font-semibold text-foreground">{engineNames[engine]}</span>;
}

export function Answering({ engine, model, effort, instead }: { engine: Engine | undefined; model: string | null; /** Undefined: not known, so not said. Null: never set. */ effort: string | null | undefined;
  /** Another company that answers in the place of the one asked, for now: it is said where the model stands (`standIn`). */ instead?: string | null }) {
  return (
    // Takes what the buttons leave; when that is too little to keep all three, it takes a line of its own above them.
    <div role="group" aria-label="谁在答" className="flex min-w-[150px] flex-1 basis-0 items-center justify-end gap-2 text-label">
      {engine && <EngineMark engine={engine} />}
      {instead ? <span title={model ? `原来用 ${model}` : undefined} className="min-w-[3em] truncate">临时用 {instead}</span>
        : model && <span title={model} className="min-w-[3em] truncate">{model}</span>}
      {effort !== undefined && <HowHard effort={effort} />}
    </div>
  );
}

/** How hard it thinks: the bars and a word. Null: never set. */
export function HowHard({ effort }: { effort: string | null }) {
  const said = effortSaid(effort);
  return (
    <span className="flex flex-none items-center gap-[5px]">
      {said.bars !== null && <Bars lit={said.bars} />}
      {/* Last to go when there is very little room: the bars stay, and it is still read out. */}
      <span className="@max-[13rem]:sr-only">{said.word}</span>
    </span>
  );
}

export function Bars({ lit }: { lit: number }) {
  return (
    <span aria-hidden="true" className="inline-flex items-end gap-0.5">
      {[1, 2, 3, 4].map(level => <i key={level} style={{ height: `${Math.round(13 * (level + 1) / 5)}px` }} className={`w-1 rounded-[2px] ${level <= lit ? "bg-foreground" : "bg-line-strong"}`} />)}
    </span>
  );
}
