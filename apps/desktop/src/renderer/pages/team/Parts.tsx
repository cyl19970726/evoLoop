/** What can be seen of one side of 团队. A part is here only when it is made. */
function Among<P extends string>({ label, parts, at, onGo }: { label: string; parts: ReadonlyArray<readonly [P, string]>; at: P; onGo: (part: P) => void }) {
  return (
    <nav aria-label={label} className="inline-flex flex-none rounded-[7px] border border-line-strong p-0.5">
      {parts.map(([part, name]) => (
        <button key={part} type="button" aria-current={part === at ? "page" : undefined} onClick={() => onGo(part)}
          className={`h-7 rounded-[5px] px-3.5 transition-colors duration-150 ${part === at ? "bg-selected" : "text-text-secondary hover:text-foreground"}`}>{name}</button>
      ))}
    </nav>
  );
}

export type Part = "today" | "squads" | "abilities";
const parts: ReadonlyArray<readonly [Part, string]> = [["today", "今天"], ["squads", "组织"], ["abilities", "能力"]];
export const Parts = (props: { at: Part; onGo: (part: Part) => void }) => <Among label="看成员的什么" parts={parts} {...props} />;

export type WorkPart = "stuck" | "heard";
const workParts: ReadonlyArray<readonly [WorkPart, string]> = [["stuck", "卡在哪"], ["heard", "谁收到什么"]];
export const WorkParts = (props: { at: WorkPart; onGo: (part: WorkPart) => void }) => <Among label="看协作的什么" parts={workParts} {...props} />;
/** Above what says that this one was not read: the other is made of something else, and may well be there. */
export const PartsAlone = (props: { at: WorkPart; onGo: (part: WorkPart) => void }) => <div className="flex flex-none px-7 pt-4"><WorkParts {...props} /></div>;
