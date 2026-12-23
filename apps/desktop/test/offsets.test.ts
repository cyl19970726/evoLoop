import assert from "node:assert/strict";
import test from "node:test";
import { Offsets } from "../src/renderer/list/offsets";

test("rows keep their place whatever is added before, after or in between", () => {
  let seed = 3;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const offsets = new Offsets(50), heights = new Map<string, number>();
  let keys: string[] = [], next = 0;
  for (let round = 0; round < 500; round += 1) {
    const more = Array.from({ length: random(40) }, () => `k${next += 1}`), kind = random(4);
    keys = kind === 0 ? [...more, ...keys] : kind === 1 ? [...keys, ...more] : kind === 2 ? keys.toSpliced(random(keys.length + 1), random(5), ...more) : keys;
    offsets.setKeys(keys);
    for (let n = 0; n < 5 && keys.length; n += 1) { const key = keys[random(keys.length)]!, height = 1 + random(200); heights.set(key, height); offsets.measured(key, height); }
    const tops = [0];
    for (const key of keys) tops.push(tops.at(-1)! + (heights.get(key) ?? 50));
    assert.equal(offsets.length, tops.at(-1));
    if (!keys.length) continue;
    const at = random(keys.length), y = random(tops.at(-1)! + 100);
    assert.equal(offsets.top(at), tops[at]);
    assert.equal(offsets.at(keys[at]!), at);
    assert.equal(offsets.find(y), Math.max(0, Math.min(keys.length, tops.findIndex(top => top > y) < 0 ? keys.length : tops.findIndex(top => top > y)) - 1));
  }
});
