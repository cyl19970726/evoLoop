import { Component, createRef, memo, type ReactElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Offsets } from "./offsets";

export interface LongListProps<T> {
  /** Position and measured heights are kept under this name while the page lives: coming back shows the same place. Another list needs another `key` too. */
  name: string;
  items: readonly T[];
  keyOf(item: T): string;
  /** Has to be the same function from one drawing to the next (`useCallback`, or outside the component): then a row is drawn again only when its item changed. */
  render(item: T): ReactNode;
  /** A usual row height in pixels: used for a row until it was drawn once. */
  guess?: number;
  /** Nearly at the first row: load what is before it. Asked once for each `startKey`, and again after it was left out for a while. */
  onNearStart?(): void;
  /**
   * How far up has been read, when the first row does not say it: a row that stays on top (a Task's card, a fold of steps) would keep the
   * list from asking again. Without it, the first row's key.
   */
  startKey?: string;
  /** Whether the end is in sight and followed; for a "back to the newest" button. */
  onFollowing?(following: boolean): void;
  before?: ReactNode;
  after?: ReactNode;
  className?: string;
  label: string;
}
/** Following the end, or a row and how far its top is above the top of the screen (below it when negative). */
interface Place { following: boolean; key: string | null; within: number; offsets: Offsets }
const remembered = new Map<string, Place>(), mostRemembered = 50;
/** Closer to the end than this is at the end. */
const nearEnd = 48;

const Row = memo(function Row({ id, item, render }: { id: string; item: unknown; render: (item: never) => ReactNode }) {
  // flow-root: a margin inside belongs to the row, so its height is the whole of it.
  return <div data-row={id} style={{ display: "flow-root" }}>{render(item as never)}</div>;
}) as <T>(props: { id: string; item: T; render: (item: T) => ReactNode }) => ReactElement;

/**
 * A list of any length whose rows have any height. Drawn is only what is in sight and a screen above and below it. While the end is in sight it stays
 * there; otherwise what the person is looking at does not move, whatever is added or grows above or below. The browser's own search does not find
 * rows that are not drawn. A class, because all of it is about what the last drawing left on the screen.
 */
export class LongList<T> extends Component<LongListProps<T>> {
  private readonly scroller = createRef<HTMLDivElement>();
  private readonly rows = createRef<HTMLDivElement>();
  private readonly place: Place;
  private items: readonly T[] | null = null;
  /** The height of the screen the rows are seen through, as of the last look. */
  private view = 900;
  private drawn = { from: 0, to: 0 };
  /** Where the scroller was when it was last looked at or moved from here. */
  private lastTop = 0;
  private askedFor: string | undefined;
  private told: boolean | null = null;
  private observer: ResizeObserver | null = null;
  /** Drawings in a row that did not fill the screen. */
  private rounds = 0;

  constructor(props: LongListProps<T>) {
    super(props);
    this.place = remembered.get(props.name) ?? { following: true, key: null, within: 0, offsets: new Offsets(props.guess ?? 72) };
  }

  /** To the newest, and stay there while more comes. */
  toEnd(): void { this.place.following = true; this.place.key = null; this.forceUpdate(); }
  /** Brings one row into the upper third of the screen. False: it is not among the items. */
  to(key: string): boolean {
    if (this.place.offsets.at(key) < 0) return false;
    Object.assign(this.place, { following: false, key, within: -this.view / 3 });
    this.forceUpdate();
    return true;
  }

  // ---- What to draw ---------------------------------------------------------------------------------------------------------------------

  /** Where the scroller should be, counted from the first row. */
  private wanted(): number {
    const { following, key, within, offsets } = this.place, at = following || key === null ? -1 : offsets.at(key);
    return at < 0 ? Math.max(0, offsets.length - this.view) : offsets.top(at) + within;
  }
  private range(top: number): { from: number; to: number } {
    const { offsets } = this.place;
    return offsets.count ? { from: offsets.find(top - this.view), to: offsets.find(top + 2 * this.view) + 1 } : { from: 0, to: 0 };
  }
  render(): ReactNode {
    const { items, keyOf, render, before, after, className, label } = this.props, { offsets } = this.place;
    if (this.items !== items) { this.items = items; offsets.setKeys(items.map(keyOf)); }
    const { from, to } = this.drawn = this.range(this.wanted());
    return (
      <div ref={this.scroller} onScroll={this.onScroll} role="region" aria-label={label} tabIndex={0} className={className}
        style={{ position: "relative", overflowY: "auto", overflowAnchor: "none", minHeight: 0, flex: "1 1 0%", outline: "none" }}>
        {before}
        <div ref={this.rows} style={{ paddingTop: offsets.top(from), paddingBottom: offsets.length - offsets.top(to) }}>
          {items.slice(from, to).map((item, at) => { const key = offsets.key(from + at)!; return <Row key={key} id={key} item={item} render={render} />; })}
        </div>
        {after}
      </div>
    );
  }

  // ---- After drawing: measure, and put everything back in its place before it is seen ---------------------------------------------------------

  componentDidMount(): void {
    this.observer = new ResizeObserver(() => { if (this.settle()) flushSync(() => this.forceUpdate()); });
    this.observer.observe(this.scroller.current!); this.observer.observe(this.rows.current!);
    // Drawing again from here still happens before anything is seen.
    if (this.settle()) this.forceUpdate();
  }
  /** The person may have scrolled since the last scroll event. Taken in before the screen changes, or putting things back would undo it. */
  getSnapshotBeforeUpdate(): null { this.notice(); return null; }
  componentDidUpdate(): void { if (this.settle()) this.forceUpdate(); }
  componentWillUnmount(): void {
    this.observer?.disconnect();
    remembered.delete(this.props.name); remembered.set(this.props.name, this.place);
    if (remembered.size > mostRemembered) remembered.delete(remembered.keys().next().value!);
  }
  /** True: the rows were guessed too high, and more have to be drawn to fill the screen. */
  private settle(): boolean {
    const scroller = this.scroller.current, rows = this.rows.current, { offsets } = this.place;
    // Not on screen at all: nothing can be measured.
    if (!scroller || !rows || !scroller.clientHeight) return false;
    this.view = scroller.clientHeight;
    for (const row of rows.children) offsets.measured((row as HTMLElement).dataset.row!, row.getBoundingClientRect().height);
    const start = rows.offsetTop, top = this.place.following ? scroller.scrollHeight - scroller.clientHeight : start + this.wanted();
    if (Math.abs(scroller.scrollTop - top) >= 0.5) scroller.scrollTop = top;
    this.lastTop = scroller.scrollTop;
    this.rounds = this.covers(this.lastTop - start, 0) ? 0 : this.rounds + 1;
    if (this.rounds > 0 && this.rounds < 8) return true;
    this.anchor();
    this.after();
    return false;
  }
  /** Whether the rows from `margin` above the screen to `margin` below it are drawn. */
  private covers(top: number, margin: number): boolean {
    const { offsets } = this.place, { from, to } = this.drawn;
    return (from === 0 || offsets.top(from) <= top - margin) && (to >= offsets.count || offsets.top(to) >= top + this.view + margin);
  }
  /** Takes over where the person scrolled to. False: nowhere. */
  private notice(): boolean {
    const scroller = this.scroller.current!, { place } = this, top = scroller.scrollTop;
    // Out of sight everything reads as nought, which is not the person having scrolled.
    if (!scroller.clientHeight || Math.abs(top - this.lastTop) < 0.5) return false;
    // Only the person going up lets go of the end; more text below does not.
    place.following = scroller.scrollHeight - scroller.clientHeight - top < nearEnd || place.following && top > this.lastTop;
    this.lastTop = top;
    this.anchor();
    return true;
  }
  /** Remembers the place by the first row on screen, from what is drawn and not from the numbers: those may already be about the next drawing. */
  private anchor(): void {
    const { place } = this, rows = this.rows.current!.children, edge = this.scroller.current!.getBoundingClientRect().top;
    if (place.following || !rows.length) { place.following = true; place.key = null; return; }
    let low = 0, high = rows.length - 1;
    while (low < high) { const middle = (low + high) >> 1; if (rows[middle]!.getBoundingClientRect().bottom > edge) high = middle; else low = middle + 1; }
    const row = rows[low] as HTMLElement;
    place.key = row.dataset.row!; place.within = edge - row.getBoundingClientRect().top;
  }
  private readonly onScroll = (): void => {
    // Drawn within this frame, so a fast scroll does not outrun it.
    if (!this.notice()) return;
    if (!this.covers(this.lastTop - this.rows.current!.offsetTop, this.view / 2)) flushSync(() => this.forceUpdate()); else this.after();
  };
  private after(): void {
    const { following } = this.place, { onFollowing, onNearStart, startKey } = this.props, first = startKey ?? this.place.offsets.key(0);
    if (this.told !== following) { this.told = following; onFollowing?.(following); }
    if (!onNearStart) this.askedFor = undefined;
    else if (first !== undefined && this.askedFor !== first && this.lastTop < 2 * this.view) { this.askedFor = first; onNearStart(); }
  }
}
