/** What can be seen of who is in the team. One is here only when it is made. */
export type Part = "today" | "abilities";
const parts: ReadonlyArray<readonly [Part, string]> = [["today", "今天"], ["abilities", "能力"]];

export function Parts({ at, onGo }: { at: Part; onGo: (part: Part) => void }) {
  return (
    <nav aria-label="看成员的什么" className="inline-flex flex-none rounded-[7px] border border-line-strong p-0.5">
      {parts.map(([part, name]) => (
        <button key={part} type="button" aria-current={part === at ? "page" : undefined} onClick={() => onGo(part)}
          className={`h-7 rounded-[5px] px-3.5 transition-colors duration-150 ${part === at ? "bg-selected" : "text-text-secondary hover:text-foreground"}`}>{name}</button>
      ))}
    </nav>
  );
}
