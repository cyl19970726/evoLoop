// Typography for a full Markdown text read in the center (documents, knowledge), on design tokens only.
// MarkdownBody applies it to every Markdown text; pages that typeset other long text (a candidate, a revision) use it too.
import { cn } from "@evoloop/ui";
import { codeBlockProse } from "./codeBlock";

/** Everything but tables. */
export const readingBase = cn("text-body leading-(--leading-reading) text-foreground",
  "[&_:is(p,li,td,th,h1,h2,h3,h4,h5,h6,dt,dd)]:text-foreground",
  "[&_h1]:mb-3 [&_h1]:mt-9 [&_h1]:text-heading [&_h1]:font-semibold [&_h1]:leading-(--leading-tight)",
  "[&_h2]:mb-3 [&_h2]:mt-9 [&_h2]:text-heading [&_h2]:font-semibold [&_h2]:leading-(--leading-tight)",
  "[&_h3]:mb-2 [&_h3]:mt-7 [&_h3]:text-body [&_h3]:font-semibold",
  "[&_:is(h4,h5,h6)]:mb-2 [&_:is(h4,h5,h6)]:mt-6 [&_:is(h4,h5,h6)]:font-semibold",
  "[&_p]:my-3 [&_ul]:my-3 [&_ol]:my-3 [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-6 [&_ol]:pl-6 [&_li]:my-0.5",
  "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote_p]:text-text-secondary [&_hr]:my-6 [&_hr]:border-border",
  "[&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-small",
  "[&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-4 [&_pre]:text-small [&_pre]:leading-(--leading-body) [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  codeBlockProse("muted"));


/** Tables as a grid of boxed cells: the documents and knowledge pages. */
const gridTables = "[&_table]:my-4 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-1.5";

/**
 * Tables as the agent chat drawings have them (ChatDone, ReaderStates 5): the full width in one rounded frame, the head row smaller and in the
 * quieter colour, rows parted by a line across and no line between columns.
 */
export const bandTables = cn("[&_table]:my-4 [&_table]:w-full [&_table]:border-separate [&_table]:border-spacing-0 [&_table]:overflow-hidden [&_table]:rounded-lg [&_table]:border [&_table]:border-border [&_table]:bg-raised",
  "[&_table_th]:px-3.5 [&_table_th]:py-2 [&_table_th]:text-left [&_table_th]:align-bottom [&_table_th]:text-caption [&_table_th]:font-normal [&_table_th]:text-muted-foreground",
  "[&_table_td]:border-t [&_table_td]:border-border [&_table_td]:px-3.5 [&_table_td]:py-2 [&_table_td]:align-top [&_table_td]:text-small [&_table_td]:tabular-nums");

export const readingProse = cn(readingBase, gridTables);

/** The Markdown source shown beside the typeset text (原文). */
export const readingSource = "overflow-x-auto whitespace-pre-wrap rounded-lg bg-muted p-4 font-mono text-small leading-(--leading-body) [overflow-wrap:anywhere]";
