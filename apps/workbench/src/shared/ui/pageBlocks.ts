// The blocks every reading page is drawn from (the canvas design of 今天, 目标与里程碑, 任务 and 文档): a 16px section heading with a quiet count, and one
// raised panel whose rows are split by hairlines. One definition, so the pages read as one product and a change of spacing lands on all of them.
import { cardSurface, cn } from "@evoloop/ui";

/**
 * How wide a page's column is. Every page takes one of the two, so enlarging the window widens them all together (使用者 12-23: 一放大就只占中间一小部分).
 * `pageWidth` is for lists and boards: rows, tiles and tables take the room, up to a cap only a very wide screen reaches.
 * `readingWidth` is for what is read or filled in line by line: a task, a document, a form, settings.
 */
export const pageWidth = "mx-auto w-full max-w-[1760px]";
export const readingWidth = "mx-auto w-full max-w-[1200px]";
/** A form on a `pageWidth` page: its fields stay a length one can read across. */
export const formColumn = "w-full max-w-[880px]";
/** A section heading: 16px, semibold. A count or a time range after it takes `pageCount`. */
export const pageHeading = "m-0 text-body font-semibold text-foreground";
/** A smaller heading over a figure inside a page's column (the task page's 谁交给谁, 现在和目标): 14px, semibold, secondary. */
export const pageSubheading = "m-0 text-small font-semibold text-text-secondary";
/** The quiet part of a heading ("· 11", "· 过去 24 小时"). */
export const pageCount = "font-normal text-muted-foreground";
/** A raised panel of rows: give each row `border-t border-border first:border-t-0` (or `divide-y divide-border` on the list) and its own vertical padding. */
export const pagePanel = cn(cardSurface, "min-w-0 px-4 compact:px-4.5");
/** A section: its heading, then its panels. */
export const pageSection = "flex min-w-0 flex-col gap-3";
/** The page body: sections 36px apart on a wide screen. */
export const pageStack = "flex min-w-0 flex-col gap-6 compact:gap-9";
/** Small quiet text for data only: a time, a count, a unit. Not for an explanatory sentence (docs/frontend/principles.md). */
export const pageMuted = "text-caption text-muted-foreground";
/** A link in running text. */
export const pageLink = "rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
/** One row of a `pagePanel`: a hairline above every row but the first. Give it its own vertical padding and inner layout. */
export const pageRow = "min-w-0 border-t border-border first:border-t-0";
