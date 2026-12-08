const listItem = /^(?:\d{1,9}[.)]|[-*+])\s+(\S.*)$/;

/** Number the explicit top-level list. Older prose or mixed Markdown is a single condition. */
export function acceptanceConditions(text: string): string[] {
  const source = text.trim();
  if (!source) return [];
  const lines = source.split(/\r?\n/);
  if (!listItem.test(lines[0]!)) return [source];
  const items: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const item = listItem.exec(line);
    if (item) {
      items.push(item[1]!.trim());
    } else if (/^\s{2,}\S/.test(line) && !/^\s*(?:```|~~~)/.test(line)) {
      items[items.length - 1] += " " + line.trim().replace(listItem, "$1");
    } else {
      return [source];
    }
  }
  return items;
}
