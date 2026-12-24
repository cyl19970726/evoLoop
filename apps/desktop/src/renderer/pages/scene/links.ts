/** Addresses in the terminal. Only one that is read where it is pressed counts, and only https: what the application opens outside. */
import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";

export const linksOn = (screen: Terminal, open: (url: string) => void): ILinkProvider => ({
  provideLinks(y, give) {
    const buffer = screen.buffer.active;
    let first = y - 1;
    while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
    // The words of the whole line, with the place of each on the screen: a wide character takes two columns.
    let words = "";
    const places: Array<{ x: number; y: number; width: number }> = [];
    for (let row = first, line = buffer.getLine(row); line && (row === first || line.isWrapped); line = buffer.getLine(++row)) {
      for (let x = 0; x < line.length; x += 1) {
        const cell = line.getCell(x)!, width = cell.getWidth();
        if (!width) continue;
        for (const unit of (cell.getChars() || " ").split("")) { words += unit; places.push({ x: x + 1, y: row + 1, width }); }
      }
    }
    const links: ILink[] = [];
    for (const found of words.matchAll(/https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g)) {
      const url = found[0].replace(/[.,;:!?')\]]+$/, ""), from = places[found.index]!, to = places[found.index + url.length - 1]!;
      if (from.y <= y && to.y >= y) links.push({ text: url, range: { start: { x: from.x, y: from.y }, end: { x: to.x + to.width - 1, y: to.y } }, activate: () => open(url) });
    }
    give(links);
  },
});
