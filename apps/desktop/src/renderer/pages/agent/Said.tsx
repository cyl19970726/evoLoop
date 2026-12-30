/** The person's words as they are drawn: a place they pointed at while saying them is a small card above, opened to see exactly where. */
import { BookOpen, ChevronRight, Eye, FileText, GitCompare, Quote, SquareTerminal, Target } from "lucide-react";
import { readPointed, shownName, type Pointed } from "../../../shared/pointed";

export const pointedIcons = { preview: Eye, changes: GitCompare, terminal: SquareTerminal, file: FileText, said: Quote, doc: BookOpen, goal: Target } satisfies Record<Pointed["kind"], unknown>;

export function Said({ text }: { text: string }) {
  const read = readPointed(text);
  if (!read) return text;
  const { pointed, words } = read, Icon = pointedIcons[pointed.kind];
  return (
    <>
      <details className="group/pointed mb-1.5 rounded-md border border-line-strong text-label">
        <summary className="flex min-h-8 cursor-default list-none items-center gap-2 px-2.5 [&::-webkit-details-marker]:hidden">
          <Icon size={16} aria-hidden="true" className="flex-none text-text-secondary" />
          <span className="min-w-0 flex-1 truncate">{shownName(pointed)}</span>
          <ChevronRight size={16} aria-hidden="true" className="flex-none text-muted-foreground transition-transform duration-150 group-open/pointed:rotate-90" />
        </summary>
        <div className="border-t border-border px-2.5 py-1.5 font-mono text-caption text-text-secondary">
          {pointed.where.map((line, index) => <p key={index}>{line}</p>)}
          {pointed.quote && <pre className="mt-1 max-h-[200px] overflow-auto whitespace-pre-wrap">{pointed.quote}</pre>}
        </div>
      </details>
      {words}
    </>
  );
}
