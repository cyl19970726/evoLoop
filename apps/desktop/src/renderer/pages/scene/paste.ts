/** What is pasted into a terminal may carry control sequences: the one that ends a marked paste (ESC [ 201 ~) would let the lines after it run by
 * themselves. Whole sequences go, then every control character that is left, so that no escape remains however they were nested. Tabs and line
 * breaks stay. */
export const pasteable = (text: string): string => text
  .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]/g, "")
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
