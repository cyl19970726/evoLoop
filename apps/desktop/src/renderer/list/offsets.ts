/** Where each row of a long list is, from heights that were measured and one guess for the rest. Adding a row or changing one at the end costs nothing for those before it. */
export class Offsets {
  private readonly heights = new Map<string, number>();
  private keys: readonly string[] = [];
  private index = new Map<string, number>();
  /** `tops[i]` is right for every i up to `sure`. */
  private tops = new Float64Array(64);
  private sure = 0;

  constructor(private readonly guess: number) {}

  get count(): number { return this.keys.length; }
  at(key: string): number { return this.index.get(key) ?? -1; }
  key(index: number): string | undefined { return this.keys[index]; }
  setKeys(keys: readonly string[]): void {
    const before = this.keys;
    let same = 0;
    while (same < before.length && same < keys.length && before[same] === keys[same]) same += 1;
    this.keys = keys;
    if (same === before.length) for (let at = same; at < keys.length; at += 1) this.index.set(keys[at]!, at);
    else this.index = new Map(keys.map((key, at) => [key, at]));
    this.sure = Math.min(this.sure, same);
    if (this.tops.length <= keys.length) { const tops = new Float64Array(keys.length * 2); tops.set(this.tops); this.tops = tops; }
  }
  /** True when it was something else before. */
  measured(key: string, height: number): boolean {
    if (this.heights.get(key) === height) return false;
    this.heights.set(key, height);
    const at = this.index.get(key);
    if (at !== undefined) this.sure = Math.min(this.sure, at);
    return true;
  }
  /** The top of a row; the one after the last gives the length of all. */
  top(index: number): number {
    for (; this.sure < index; this.sure += 1) this.tops[this.sure + 1] = this.tops[this.sure]! + (this.heights.get(this.keys[this.sure]!) ?? this.guess);
    return this.tops[index]!;
  }
  get length(): number { return this.top(this.count); }
  /** The row that covers `y`; the first or last one when it is outside. */
  find(y: number): number {
    this.top(this.count);
    let low = 0, high = Math.max(0, this.count - 1);
    while (low < high) { const middle = (low + high + 1) >> 1; if (this.tops[middle]! <= y) low = middle; else high = middle - 1; }
    return low;
  }
}
