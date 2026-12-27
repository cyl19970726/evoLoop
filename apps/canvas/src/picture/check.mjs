// What a program can find wrong with a board before a person looks at it: words cut off or on top of each other, words too small or too pale to read,
// a value that never came, a picture that is not there. It finds what is broken, not whether the drawing is clear: that takes a look at the picture.
import { INDEX, boardsOn, nameOf, noteBox, noteSize, numbers, overlap } from "../board/format.mjs";
import { parse, walk } from "../board/parse.mjs";

/** Runs in the page of one board. @param {{ w: number, h: number, small: number }} frame */
export function lookAtPage({ w, h, small }) {
  /** `like`: what it has in common with others of its kind, however many there are. @type {Array<{ kind: string, say: string, el?: string, like?: string, at?: string }>} */
  const out = [];
  const add = (/** @type {string} */ kind, /** @type {string} */ say, /** @type {Element | null} */ el, /** @type {{ like: string, at: string } | undefined} */ more = undefined) => { if (more || out.filter(item => item.kind === kind).length < 6) out.push({ kind, say, el: el?.closest("[data-cv]")?.getAttribute("data-cv") ?? undefined, ...more }); };
  const short = (/** @type {string} */ text) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > 24 ? `${line.slice(0, 24)}…` : line; };
  const root = document.documentElement;
  const grows = getComputedStyle(root).overflowY !== "hidden";
  if (root.scrollWidth > w + 1) add("出框", `内容宽 ${root.scrollWidth}，画框只有 ${w}`, null);
  if (grows && root.scrollHeight > h + 1) add("出框", `内容高 ${root.scrollHeight}，画框只有 ${h}`, null);

  /** @type {Array<{ node: Text, el: HTMLElement, boxes: DOMRect[], text: string, size: number }>} */
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = /** @type {Text | null} */ (walker.nextNode()); node; node = /** @type {Text | null} */ (walker.nextNode())) {
    const el = node.parentElement;
    if (!el || !node.data.trim() || /^(script|style|title|noscript|option)$/i.test(el.localName)) continue;
    const look = getComputedStyle(el);
    if (look.visibility === "hidden" || look.display === "none" || Number(look.opacity) === 0) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    // What a drawn list has beyond its edge is meant not to be seen.
    const list = el.closest("[data-scrolled]")?.getBoundingClientRect(), boxes = [...range.getClientRects()].filter(box => box.width > 1 && box.height > 1 && (!list || box.bottom > list.top && box.top < list.bottom && box.right > list.left && box.left < list.right));
    if (boxes.length) texts.push({ node, el, boxes, text: node.data, size: parseFloat(look.fontSize) });
  }
  const shown = (/** @type {Element} */ el) => { let seen = 1; for (let at = /** @type {Element | null} */ (el); at; at = at.parentElement) seen *= Number(getComputedStyle(at).opacity); return seen; };

  // The letters themselves: a line is as high as its fonts want it, above a large figure there is nothing in it.
  const pen = /** @type {CanvasRenderingContext2D} */ (document.createElement("canvas").getContext("2d"));
  const bare = (/** @type {Element} */ el, /** @type {string} */ text, /** @type {number} */ high) => {
    const look = getComputedStyle(el); pen.font = `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`; pen.fontVariantCaps = /** @type {CanvasFontVariantCaps} */ (look.fontVariantCaps);
    // As it is written on the board, where a look may have made capitals of it, large or small.
    const seen = { uppercase: text.toUpperCase(), lowercase: text.toLowerCase(), capitalize: text + text.toUpperCase() }[look.textTransform] ?? text, ink = pen.measureText(seen.trim()), up = ink.fontBoundingBoxAscent, down = ink.fontBoundingBoxDescent, times = high / (up + down);
    return times > 0.5 && times < 2 ? { above: Math.max(0, up - ink.actualBoundingBoxAscent) * times, below: Math.max(0, down - ink.actualBoundingBoxDescent) * times } : { above: 0, below: 0 };
  };
  const away = /** @type {Map<Element, { el: Element, text: string, side: string, n: number }>} */ (new Map());
  const over = /** @type {Map<Element, { el: Element, text: string, side: string, far: number }>} */ (new Map());
  for (const { el, boxes, text, node } of texts) {
    if (/\{\{[^}]*\}\}/.test(text)) add("没填上", `“${short(text)}” 还是空位的写法`, el);
    const left = Math.min(...boxes.map(box => box.left)), right = Math.max(...boxes.map(box => box.right)), { above, below } = bare(el, text, boxes[0].height), top = Math.min(...boxes.map(box => box.top)) + above, bottom = Math.max(...boxes.map(box => box.bottom)) - below;
    if (el.closest("[data-scrolled]")) continue;
    // Which way it goes too far, and how far: “cut off” alone sends one looking at the wrong thing.
    const past = (/** @type {{ left: number, top: number, right: number, bottom: number }} */ edge) => /** @type {Array<[string, number]>} */ ([["右边", right - edge.right], ["左边", edge.left - left], ["下边", bottom - edge.bottom], ["上边", edge.top - top]]).sort((a, b) => b[1] - a[1])[0];
    const gone = (/** @type {{ left: number, top: number, right: number, bottom: number }} */ edge) => left >= edge.right || right <= edge.left || top >= edge.bottom - 1 || bottom <= edge.top + 1;
    // From the innermost out: a layer that hides it altogether is told once for all it hides, a piece cut off by itself.
    let told = false;
    for (let at = /** @type {HTMLElement | null} */ (el); at && at !== document.body; at = at.parentElement) {
      const look = getComputedStyle(at), box = at.getBoundingClientRect(), clips = /hidden|clip/.test(`${look.overflowX} ${look.overflowY}`);
      if (clips && at !== el && gone(box)) { const all = away.get(at); if (all) all.n++; else away.set(at, { el, text, side: past(box)[0], n: 1 }); told = true; break; }
      const cutX = look.overflowX !== "visible" && (right > box.right + 1 || left < box.left - 1), cutY = look.overflowY !== "visible" && (bottom > box.bottom + 2 || top < box.top - 2);
      if ((cutX && !/auto|scroll/.test(look.overflowX) || cutY && !/auto|scroll/.test(look.overflowY)) && !look.webkitLineClamp?.match(/\d/)) { add(look.textOverflow === "ellipsis" ? "省略" : "切断", `“${short(text)}” ${look.textOverflow === "ellipsis" ? "被省略号截掉了" : `${past(box)[0]}被切掉 ${Math.ceil(past(box)[1])}px`}`, el); told = true; break; }
      if (/absolute|fixed/.test(look.position)) break;
    }
    if (told) continue;
    if (right > w + 1 || left < -1 || bottom > (grows ? Math.max(h, 0) : h) + 1 || top < -1) { const [side, far] = past({ left: 0, top: 0, right: w, bottom: h }); add("出框", `“${short(text)}” 伸到画框${side}外面 ${Math.ceil(far)}px`, el); continue; }
    // Words that run out of the box they stand in, onto what is beside it.
    const holder = /** @type {HTMLElement} */ (node.parentElement), box = holder.getBoundingClientRect();
    if (getComputedStyle(holder).display !== "inline" && right > box.right + 2 && getComputedStyle(holder).overflowX === "visible" && box.width > 0) { add("撑破", `“${short(text)}” 比它的框宽 ${Math.round(right - box.right)}`, el); continue; }
    // And out of the card it stands on, by any edge. What is placed on an edge by its own position is meant so.
    for (let at = /** @type {HTMLElement | null} */ (el); at && at !== document.body; at = at.parentElement) {
      const look = getComputedStyle(at), card = at.getBoundingClientRect(); if (card.width > w - 2 && card.height > h - 2) break;
      if (look.backgroundImage !== "none" || !/rgba\(.*, 0\)|transparent/.test(look.backgroundColor) || parseFloat(look.borderTopWidth) && parseFloat(look.borderBottomWidth) && parseFloat(look.borderLeftWidth)) {
        const [side, far] = past(card);
        if (far > Math.max(2, over.get(at)?.far ?? 0)) over.set(at, { el, text, side, far });
        break;
      }
      if (/absolute|fixed/.test(look.position)) break;
    }
  }

  for (const { el, text, side, far } of over.values()) add("撑破", `“${short(text)}” 伸到它那张卡片的${side}外面 ${Math.ceil(far)}px：把卡片放大，或把字减少`, el);
  for (const { el, text, side, n } of away.values()) add("切断", `“${short(text)}”${n > 1 ? `等 ${n} 处` : ""} 整个看不见：在外面那一层的${side}以外，被它裁掉了。画的就是往下滚的一页，在那一层写 data-scrolled`, el);

  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j];
    if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    for (const one of a.boxes) for (const two of b.boxes) {
      // Lines of text are taller than their letters, large ones by a lot: the letters are what counts.
      const spare = (/** @type {DOMRect} */ box, /** @type {number} */ size) => Math.max(0, box.height - size) / 2, p = spare(one, a.size), q = spare(two, b.size);
      const x = Math.min(one.right, two.right) - Math.max(one.left, two.left), y = Math.min(one.bottom - p, two.bottom - q) - Math.max(one.top + p, two.top + q);
      if (x > 3 && y > Math.min(one.height - 2 * p, two.height - 2 * q) * 0.3 && shown(a.el) > 0.1 && shown(b.el) > 0.1) {
        const top = document.elementFromPoint((Math.max(one.left, two.left) + Math.min(one.right, two.right)) / 2, (Math.max(one.top, two.top) + Math.min(one.bottom, two.bottom)) / 2);
        // One lies on a card that covers the other: that is a layer, not a collision, unless both still show.
        const covers = top && !(a.el.contains(top) || top.contains(a.el)) !== !(b.el.contains(top) || top.contains(b.el));
        if (!covers || !hidden(a.el, b.el)) add("叠字", `“${short(a.text)}” 和 “${short(b.text)}” 叠在一起`, a.el);
        j = texts.length; break;
      }
    }
  }
  /** One of them stands under a filled box of the other's. */
  function hidden(/** @type {Element} */ a, /** @type {Element} */ b) {
    const filled = (/** @type {Element} */ el, /** @type {Element} */ other) => { for (let at = /** @type {Element | null} */ (el); at && !at.contains(other); at = at.parentElement) { const look = getComputedStyle(at); if (look.backgroundImage !== "none" || !/rgba\(.*, 0\)|transparent/.test(look.backgroundColor)) return true; } return false; };
    return filled(a, b) || filled(b, a);
  }

  const parts = (/** @type {string} */ color) => { const found = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+%?))?/.exec(color); return found ? [Number(found[1]), Number(found[2]), Number(found[3]), found[4] === undefined ? 1 : parseFloat(found[4]) / (found[4].endsWith("%") ? 100 : 1)] : null; };
  const hex = (/** @type {number[]} */ color) => `#${color.slice(0, 3).map(c => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
  const light = (/** @type {number[]} */ [r, g, b]) => { const line = (/** @type {number} */ c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * line(r) + 0.7152 * line(g) + 0.0722 * line(b); };
  /** What is painted right behind the words, whoever it belongs to: a field of colour laid under them is often no parent of theirs. @param {HTMLElement} el @param {DOMRect} box @returns {number[] | null} */
  const behind = (el, box) => {
    const pile = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2), from = pile.indexOf(el), under = /** @type {Element[]} */ (from < 0 ? [] : pile.slice(from));
    if (from < 0) for (let at = /** @type {Element | null} */ (el); at; at = at.parentElement) under.push(at);
    for (const at of under) {
      const look = getComputedStyle(at), drawn = at instanceof SVGElement;
      if (drawn && at.localName === "svg" && look.backgroundImage === "none" && !parts(look.backgroundColor)?.[3]) continue;
      if (!drawn && look.backgroundImage !== "none" || Number(look.opacity) < 0.98) return null;
      const color = parts(drawn && at.localName !== "svg" ? look.fill : look.backgroundColor);
      if (color && color[3] > 0.98) return color;
      if (color && color[3] > 0 || drawn && at.localName !== "svg") return null;
    }
    return [255, 255, 255, 1];
  };
  // What lets the pointer through is painted all the same.
  const reach = document.createElement("style"); reach.textContent = "*{pointer-events:auto!important}"; document.head.append(reach);
  for (const { el, text, size, boxes } of texts) {
    if (el.closest("svg")) continue;
    if (size < small) add("太小", `“${short(text)}” 只有 ${size}px`, el, { like: `只有 ${size}px`, at: short(text) });
    // A whole sentence in caption size: an explanation nobody reads.
    else if (size <= 12.5 && [...text.trim()].length >= 18) add("小字长句", `“${short(text)}” 是 ${size}px 的一整句`, el, { like: `${size}px 的一整句`, at: short(text) });
    const ink = parts(getComputedStyle(el).color), ground = behind(el, boxes[0]);
    if (!ink || !ground || ink[3] < 0.98) continue;
    const a = light(ink), b = light(ground), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), need = size >= 24 || size >= 18.5 && Number(getComputedStyle(el).fontWeight) >= 700 ? 3 : 4.5;
    if (ratio < need) add("看不清", `“${short(text)}” 对比只有 ${ratio.toFixed(1)}，要 ${need}`, el, { like: `${hex(ink)} 的字在 ${hex(ground)} 上，对比只有 ${ratio.toFixed(1)}，要 ${need}`, at: short(text) });
  }
  // How near the letters come to the edges of the card they are seen on, whoever it belongs to: words are often laid over a box that is no parent of theirs.
  const rooms = /** @type {Map<Element, Record<string, { room: number, line: number, el: Element, text: string, size: number }>>} */ (new Map());
  /** Measured as shown: what is drawn to a smaller scale has smaller letters, and less room. @param {Element} el */
  const scale = el => { const box = el.getBoundingClientRect(), own = el instanceof SVGGraphicsElement ? el.getBBox() : { width: /** @type {HTMLElement} */ (el).offsetWidth, height: /** @type {HTMLElement} */ (el).offsetHeight }; return Math.sqrt(box.width * box.height / (own.width * own.height)) || 1; };
  for (const { el, text, size, boxes } of texts) {
    if (el.closest("[data-scrolled]")) continue;
    const first = boxes[0], shrunk = scale(el), { above, below } = bare(el, text, first.height / shrunk), card = document.elementsFromPoint(first.left + first.width / 2, first.top + first.height / 2).find(at => {
      const look = getComputedStyle(at), drawn = at instanceof SVGElement; if (drawn && at.localName !== "rect") return false;
      return (parts(drawn ? look.fill : look.backgroundColor)?.[3] ?? 0) > 0.05 || (drawn ? look.stroke !== "none" : parseFloat(look.borderTopWidth) && parseFloat(look.borderBottomWidth) && parseFloat(look.borderLeftWidth));
    }), edge = card?.getBoundingClientRect();
    if (!card || !edge || edge.width > w * 0.95 && edge.height > h * 0.95 || /^(button|td|th|a)$/.test(card.localName)) continue;
    const near = rooms.get(card) ?? {}, top = Math.min(...boxes.map(box => box.top)) - edge.top, bottom = edge.bottom - Math.max(...boxes.map(box => box.bottom)), left = Math.min(...boxes.map(box => box.left)) - edge.left, right = edge.right - Math.max(...boxes.map(box => box.right)); rooms.set(card, near);
    // `room` to the letters, `line` to the lines they stand in.
    for (const [side, line, room] of /** @type {Array<[string, number, number]>} */ ([["上边", top, top + above * shrunk], ["下边", bottom, bottom + below * shrunk], ["左边", left, left], ["右边", right, right]])) if (room < (near[side]?.room ?? Infinity)) near[side] = { room, line, el, text, size: size * shrunk };
  }
  // Close to one edge with more room at the other: filled too full, or slipped. The same all round is a label, and meant so, also where its letters hang low.
  for (const near of rooms.values()) for (const [one, other] of [["上边", "下边"], ["左边", "右边"]]) {
    const [tight, wide] = near[one].room < near[other].room ? [one, other] : [other, one], { room, el, text, size } = near[tight];
    if (size >= 14 && room > -size / 2 && room < Math.min(10, size * 0.4) && near[wide].room > Math.max(room, 0) * 2 + 4 && near[wide].line > near[tight].line + 4) { add("贴边", `“${short(text)}” 离它那张卡片的${tight}只有 ${Math.max(0, Math.round(room))}px，对面有 ${Math.round(near[wide].room)}px`, el); break; }
  }
  // A line whose whole length lies under something filled: drawn, and never seen.
  reach.textContent += "svg path,svg line,svg polyline{pointer-events:stroke!important}";
  for (const line of /** @type {NodeListOf<SVGGeometryElement>} */ (document.querySelectorAll("svg path, svg line, svg polyline"))) {
    const look = getComputedStyle(line), svg = line.ownerSVGElement, box = line.getBoundingClientRect(), long = Math.max(box.width, box.height), to = line.getScreenCTM();
    if (!svg || !to || line.closest("defs, marker, symbol, clipPath, mask") || look.fill !== "none" || look.stroke === "none" || look.visibility === "hidden" || long < 24 || shown(line) < 0.1) continue;
    const all = line.getTotalLength(); let under = 0, seen = 0;
    for (let i = 1; i < 16; i++) {
      const at = line.getPointAtLength(all * i / 16).matrixTransform(to);
      if (at.x < 1 || at.y < 1 || at.x > w - 1 || at.y > h - 1) continue;
      seen++;
      for (let top = document.elementFromPoint(at.x, at.y); top && !top.contains(svg) && !svg.contains(top); top = top.parentElement) { const color = parts(getComputedStyle(top).backgroundColor); if (color && color[3] > 0.98) { under++; break; } }
    }
    if (seen > 3 && under === seen) add("线没了", "这条线整条被一个有底色的框盖住了：把框挪到线的下面，或去掉底色", line);
  }
  // Words half under a filled box of something else, with the other half to be seen: what lies over them was not made to.
  // The lines of one phrase count together: one of them gone and the next to be seen is half of it.
  const whole = /** @type {Map<HTMLElement, { boxes: DOMRect[], text: string }>} */ (new Map());
  for (const { el, boxes, text } of texts) { const all = whole.get(el); if (all) { all.boxes.push(...boxes); all.text += text; } else whole.set(el, { boxes: [...boxes], text }); }
  for (const [el, { boxes, text }] of whole) {
    if (el.closest("svg, [data-scrolled]") || shown(el) < 0.1) continue;
    let under = 0, seen = 0, by = "";
    for (const box of boxes) for (const y of [0.25, 0.5, 0.78]) for (let i = 1; i < 8; i++) {
      const x = box.left + box.width * i / 8, at = box.top + box.height * y; if (x < 1 || at < 1 || x > w - 1 || at > h - 1) continue;
      const first = document.elementFromPoint(x, at); let covered = false;
      for (let top = first; top && !top.contains(el) && !el.contains(top); top = top.parentElement) { const look = getComputedStyle(top), color = parts(look.backgroundColor); if (color && color[3] > 0.98 && Number(look.opacity) > 0.98) { covered = true; by ||= short(/** @type {HTMLElement} */ (top).innerText ?? ""); break; } }
      if (covered) under++; else if (first && (first === el || el.contains(first) || first.contains(el))) seen++;
    }
    if (under > 3 && seen > 3) add("盖住", `“${short(text)}” 有一截被${by ? `“${by}”那一块` : "一个有底色的框"}盖住了。是弹出来的就不用管，是挡着了就挪开`, el, { like: "字有一截被别的框盖住了。是弹出来的就不用管，是挡着了就挪开", at: `${short(text)}”被“${by || "一个有底色的框"}` });
  }
  reach.remove();
  for (const img of document.images) if (img.complete && !img.naturalWidth) add("没图", `图片 ${short(img.getAttribute("src") ?? "")} 没有出来`, img);
  if (!document.body.innerText.trim() && !document.querySelector("img, svg, canvas, video")) add("空白", "这一块什么都没有", null);
  // Words in boxes are read, not seen. A picture is what is drawn: shapes, lines between things, cells one can count; icons and rules are too small to be one. Screens and tables are what they are.
  if (w >= 700 && h >= 400 && texts.length > 3 && !document.querySelector("button, input, select, textarea, table")) {
    let drawn = 0;
    for (const el of document.body.querySelectorAll("svg, img, canvas, video, :not(svg *)")) {
      const svg = el instanceof SVGSVGElement, box = el.getBoundingClientRect(); let wide = box.width, tall = box.height;
      if (svg) { if (el.ownerSVGElement) continue; const all = el.getBBox(), to = el.getScreenCTM(); wide = Math.min(wide, all.width * (to?.a ?? 1)); tall = Math.min(tall, all.height * (to?.d ?? 1)); if (Math.max(wide, tall) < 48) continue; }
      else if (!/^(img|canvas|video)$/.test(el.localName)) { const color = parts(getComputedStyle(el).backgroundColor); if (!color || color[3] < 0.1 || el.textContent?.trim() || el.querySelector("svg, img") || Math.min(wide, tall) < 5 || wide * tall > w * h * 0.25) continue; }
      drawn += Math.max(wide, 12) * Math.max(tall, 12);
    }
    // Each arrow a drawing of its own: small one by one, a flow together.
    const arrows = [...document.querySelectorAll("svg path, svg line, svg polyline")].filter(one => getComputedStyle(one).markerEnd !== "none").length;
    if (drawn < w * h * 0.025 && arrows < 4) add("没有图", "只有框和字。把要讲的画出来：几个就画几个，多少画成条，先后画成线。本来就是界面、文字稿的不用管", null, { like: "只有框和字。把要讲的画出来：几个就画几个，多少画成条，先后画成线。本来就是界面、文字稿的不用管", at: "整块" });
  }
  return out;
}

/** What the files alone show. @param {{ index: import("../board/format.mjs").Index, files: Record<string, { text: string }>, trouble: string[] }} canvas */
export function lookAtFiles({ index, files, trouble }) {
  const out = trouble.map(say => ({ file: "canvas.json", kind: /文件有，位置表里没有/.test(say) ? "没登记" : "位置表", say })), many = numbers(index);
  const label = (/** @type {string} */ path) => `第 ${many.get(path)} 块“${nameOf(index, path)}”`;
  for (const page of index.pages.length ? index.pages.map(item => item.id) : [undefined]) {
    const list = boardsOn(index, page), notes = Object.entries(index.notes).filter(([, note]) => note.kind === "title1" && (note.page ?? index.pages[0]?.id) === page);
    for (let i = 0; i < list.length; i++) {
      for (const other of list.slice(i + 1)) if (overlap(index.boards[list[i]], index.boards[other])) out.push({ file: list[i], kind: "压住", say: `${label(list[i])}和${label(other)}压在一起` });
      // The name stands above a board: a title there must leave it free.
      for (const [id, note] of notes) if (overlap({ ...noteBox(note), w: Math.min(noteBox(note).w, [...(note.text ?? "")].length * noteSize(note)) }, { ...index.boards[list[i]], y: index.boards[list[i]].y - 44, h: index.boards[list[i]].h + 44 })) out.push({ file: list[i], kind: "压住", say: `标题“${(note.text ?? id).slice(0, 16)}”压到${label(list[i])}` });
    }
    // Columns that miss each other by a little look like a slip; by much, like two groups.
    const lefts = [...new Set(list.map(path => index.boards[path].x))].sort((a, b) => a - b);
    for (let i = 1; i < lefts.length; i++) {
      const [one, other] = [lefts[i - 1], lefts[i]].map(x => /** @type {string} */ (list.find(path => index.boards[path].x === x))), off = lefts[i] - lefts[i - 1];
      if (off < Math.min(index.boards[one].w, index.boards[other].w) * 0.2) out.push({ file: other, kind: "没对齐", say: `${label(other)}的左边和${label(one)}差 ${off}：上下两排对到同一条线上` });
    }
  }
  for (const [path, file] of Object.entries(files)) {
    if (index.boards[path] && !index.boards[path].title) out.push({ file: path, kind: "没名字", say: `${path} 没有 title，墙上只能显示文件名` });
    const doc = parse(file.text);
    for (const el of walk(doc.scope)) if (el.closeStart === el.end && !el.raw && el.kids.length && !["li", "p", "td", "th", "tr", "dt", "dd", "option", "tbody", "thead"].includes(el.tag)) { out.push({ file: path, kind: "没收尾", say: `<${el.tag}>（元素 ${el.id}）没有结束标签` }); break; }
    if (/\son[a-z]+\s*=\s*["'][^"'{]/i.test(file.text.slice(doc.scope.openEnd, doc.scope.closeStart))) out.push({ file: path, kind: "写法", say: "有 onclick=\"…\" 这样的写法，不会起作用；用 onClick=\"{{ 名字 }}\"" });
  }
  return out;
}
/**
 * What the check says, line by line. The same fault in many places — one pale grey, one small size — is one line with how many and where: it is mended once.
 * @param {Array<{ file: string, kind: string, say: string, n: number | null, el?: string, like?: string, at?: string }>} found @returns {string[]}
 */
export function tellFaults(found) {
  const alike = /** @type {Map<string, typeof found>} */ (new Map()), key = (/** @type {typeof found[number]} */ item) => item.like ? `${item.kind} ${item.like}` : "";
  for (const item of found) if (key(item)) alike.set(key(item), [...alike.get(key(item)) ?? [], item]);
  const place = (/** @type {typeof found[number]} */ item) => `${item.n ? `第 ${item.n} 块` : ""}${item.file === INDEX ? "" : `（${item.file}${item.el ? `，元素 ${item.el}` : ""}）`}`;
  return found.flatMap(item => {
    const all = alike.get(key(item)) ?? [item];
    if (all[0] !== item) return [];
    if (all.length === 1) return [`${place(item)} ${item.kind}：${item.say}`];
    const boards = [...new Set(all.map(one => one.n ?? one.file))];
    return [`${item.kind}：${item.like}。一共 ${all.length} 处，在第 ${boards.slice(0, 12).join("、")} 块${boards.length > 12 ? `等 ${boards.length} 块` : ""}；比如${place(item)}“${item.at}”`];
  });
}
/** Those that keep a canvas from being shown to a person; the others are worth a look. */
export const BLOCKING = new Set(["出框", "切断", "叠字", "没填上", "没图", "空白", "压住", "没收尾", "位置表", "出错", "线没了"]);
