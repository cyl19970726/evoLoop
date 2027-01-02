import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";

const segmenter = new Intl.Segmenter();
const whole = { offset: 0, leading: false, clipTail: false };

/** Find the first whole grapheme within the pixel budget to the left of the hit. */
function firstVisible(prefix: Text, left: number): number {
  const points = [...segmenter.segment(prefix.data)].map(part => part.index).concat(prefix.length);
  const range = document.createRange();
  let low = 0, high = points.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    range.setStart(prefix, points[middle]!);
    range.collapse(true);
    if (range.getBoundingClientRect().left < left) low = middle + 1;
    else high = middle;
  }
  range.setStart(prefix, points[low]!);
  range.collapse(true);
  return range.getBoundingClientRect().left;
}

function shownPart(box: HTMLSpanElement, line: HTMLSpanElement, hit: HTMLElement, dots: HTMLSpanElement, prefix: Text | null) {
  const width = box.getBoundingClientRect().width, dotWidth = dots.getBoundingClientRect().width;
  const indent = Number.parseFloat(line.style.textIndent) || 0;
  const origin = line.getBoundingClientRect().left + indent;
  const match = hit.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(line);
  const end = range.getBoundingClientRect().right;
  if (end - origin <= width) return whole;

  const markerWidth = prefix && match.width + dotWidth <= width ? dotWidth : 0;
  const tailWidth = Math.max(0, end - match.right);
  const context = Math.min(32, Math.max(0, width - markerWidth - match.width - Math.min(tailWidth, dotWidth)));
  // Give the words after the match the rest of the line, then fill any spare room with earlier words.
  const start = Math.min(match.left - context, end - (width - markerWidth));
  const offset = prefix ? Math.max(0, firstVisible(prefix, start) - origin) : 0;
  const contentWidth = width - (offset > 0 ? markerWidth : 0);
  const clipTail = end - origin - offset > contentWidth && match.right - origin - offset > contentWidth - dotWidth;
  return { offset, leading: offset > 0 && markerWidth > 0, clipTail };
}

export function SearchText({ text, pattern, className }: { text: string; pattern: RegExp | null; className: string }) {
  const parts = useMemo(() => pattern ? text.split(new RegExp(`(${pattern.source})`, "iu")) : [text], [text, pattern]);
  const box = useRef<HTMLSpanElement>(null), line = useRef<HTMLSpanElement>(null), dots = useRef<HTMLSpanElement>(null);
  const before = useRef<HTMLSpanElement>(null), first = useRef<HTMLElement>(null);
  const [crop, setCrop] = useState(whole);
  useLayoutEffect(() => {
    const frame = box.current, content = line.current, hit = first.current, marker = dots.current;
    if (!frame || !content || !hit || !marker) return;
    const update = () => {
      const prefix = before.current?.firstChild, next = shownPart(frame, content, hit, marker, prefix instanceof Text ? prefix : null);
      setCrop(old => old.offset === next.offset && old.leading === next.leading && old.clipTail === next.clipTail ? old : next);
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(frame);
    document.fonts.addEventListener("loadingdone", update);
    return () => { resize.disconnect(); document.fonts.removeEventListener("loadingdone", update); };
  }, [parts]);
  if (parts.length === 1) return <span className={`truncate ${className}`} title={text}>{text}</span>;

  return (
    <span ref={box} className={`relative flex min-w-0 ${className}`} title={text}>
      <span ref={dots} aria-hidden="true" className={crop.leading ? "shrink-0" : "invisible absolute"}>…</span>
      {/* Move only the rendered line. The full title still supplies its accessible text and tooltip. */}
      <span ref={line} className={`min-w-0 flex-1 overflow-hidden whitespace-nowrap ${crop.clipTail ? "text-clip" : "text-ellipsis"}`}
        style={crop.offset ? { textIndent: -crop.offset } : undefined}>
        <span ref={before}>{parts[0]}</span>
        <strong ref={first} className="font-semibold text-foreground">{parts[1]}</strong>
        {parts.slice(2).map((part, index) => index % 2 ? <strong key={index} className="font-semibold text-foreground">{part}</strong> : <Fragment key={index}>{part}</Fragment>)}
      </span>
    </span>
  );
}
