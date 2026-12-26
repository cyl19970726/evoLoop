// How a sentence folds, and how much of it fills a width, in whatever fonts this machine has. Chinese is narrower on some machines than on others, so a
// box is as wide as a share of the sentence measured here, and never a number of pixels or of characters written down.
type Line = { evaluate<R, A>(pageFunction: (element: HTMLElement, arg: A) => R, arg: A): Promise<R> };

/** Shares of the sentence's own length; or `steps` boxes from its longest stretch of Chinese (between two spaces or marks) up to `to` of it. */
export type Shares = number[] | { from: "piece"; to: number; steps: number };
export type Folded = { share: number; rows: string[]; out: boolean };

/** The words on each row in boxes that wide, and whether any run out of the box. In each the sentence folds or has room to be one row; else it fails. */
export async function rowsAt(line: Line, shares: Shares): Promise<Folded[]> {
  const { whole, long, found } = await line.evaluate((element: HTMLElement, shares: Shares) => {
    const was = element.getAttribute("style"), range = document.createRange(), walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walk.nextNode()) nodes.push(walk.currentNode as Text);
    element.style.whiteSpace = "nowrap";
    range.selectNodeContents(element);
    const long = range.getBoundingClientRect().width;
    let piece = 0;
    for (const node of nodes) for (const match of node.data.matchAll(/[^\s，。、；：！？]+[，。、；：！？]*/g)) {
      if (!/\p{Script=Han}/u.test(match[0])) continue;
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      piece = Math.max(piece, range.getBoundingClientRect().width);
    }
    element.style.whiteSpace = "";
    const style = getComputedStyle(element);
    const around = style.boxSizing === "border-box"
      ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) : 0;
    const widths = Array.isArray(shares) ? shares.map(share => share * long)
      : Array.from({ length: shares.steps }, (_, n) => piece + 2 + (shares.to * long - piece - 2) * n / (shares.steps - 1));
    element.style.flex = "none";
    element.style.minWidth = "0";
    element.style.maxWidth = "none";
    const found = widths.map(width => {
      element.style.width = `${Math.ceil(width) + around}px`;
      const rows: string[] = [];
      let top = -Infinity;
      for (const node of nodes) for (let at = 0; at < node.length; at += 1) {
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        if (box.top - top > box.height / 2) { rows.push(""); top = box.top; }
        rows[rows.length - 1] += node.data[at];
      }
      return { share: width / long, rows, out: element.scrollWidth > element.clientWidth };
    });
    if (was === null) element.removeAttribute("style"); else element.setAttribute("style", was);
    return { whole: nodes.map(node => node.data).join(""), long, found };
  }, shares);
  for (const { share, rows } of found) {
    if (rows.length < 2 && share < 1) throw new Error(`did not fold in ${share.toFixed(2)} of its ${Math.round(long)}px, so nothing is measured: ${whole}`);
  }
  return found;
}

/** `words` over and over until, set in the line's own letters, they are wider than `px`. */
export async function longerThan(line: Line, px: number, words: string): Promise<string> {
  const made = await line.evaluate((element: HTMLElement, { px, words }: { px: number; words: string }) => {
    const probe = element.appendChild(document.createElement("span"));
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
    let made: string | null = null;
    for (let times = 1; times <= 20 && made === null; times += 1) {
      probe.textContent = words.repeat(times);
      if (probe.getBoundingClientRect().width > px) made = probe.textContent;
    }
    probe.remove();
    return made;
  }, { px, words });
  if (made === null) throw new Error(`twenty times over is still within ${px}px: ${words}`);
  return made;
}
