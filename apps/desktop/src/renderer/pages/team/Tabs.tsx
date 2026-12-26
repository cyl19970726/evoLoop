/** The sides of 团队, in the line at the top of the page. A side is here only when it is made. */
export type Side = "members" | "work";
const sides: ReadonlyArray<readonly [Side, string]> = [["members", "成员"], ["work", "协作"]];

export function Tabs({ at, onGo }: { at: Side; onGo: (side: Side) => void }) {
  return (
    <nav aria-label="团队的几面" className="window-still ml-2 mr-1 flex flex-none gap-1 self-stretch text-body">
      {sides.map(([side, name]) => (
        <button key={side} type="button" aria-current={side === at ? "page" : undefined} onClick={() => onGo(side)}
          className={`flex h-12 items-center border-b-2 px-3 transition-colors duration-150 ${side === at ? "border-foreground font-semibold text-foreground" : "border-transparent text-text-secondary hover:text-foreground"}`}>{name}</button>
      ))}
    </nav>
  );
}
