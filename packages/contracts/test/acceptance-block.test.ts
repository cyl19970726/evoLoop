// The acceptance block rule and the acceptance list reader run on whole 64 KB bodies, on the server and in the page: the same answers as
// before they were made linear, and no input that takes seconds.
import assert from "node:assert/strict";
import test from "node:test";
import { BLOCK_END as END, BLOCK_HEADING as HEADING, BLOCK_START as START, stripAcceptanceBlock } from "../src/acceptance-block.js";
import { acceptanceLayout } from "../src/acceptance-conditions.js";

/** The quadratic reading this rule was first written as, kept as the answer to compare with. */
function reference(content: string): string {
  const lines = content.split("\n"), kept: string[] = [];
  const read = lines.map(line => /^ {0,3}(?! )/.test(line) && !line.startsWith("\t") ? line.trim() : null);
  for (let i = 0; i < lines.length; i++) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]!)?.[1];
    if (!fence) continue;
    const end = lines.findIndex((line, j) => j > i && line.trim().startsWith(fence) && [...line.trim()].every(char => char === fence[0]));
    if (end < 0) continue;
    read.fill(null, i, end + 1);
    i = end;
  }
  for (let i = 0; i < lines.length; i++) {
    if (read[i] === START && lines.slice(i + 1).find(line => line.trim())?.trim() === HEADING) {
      const next = read.findIndex((line, j) => j > i && (line === END || line === START));
      if (next >= 0 && read[next] === END) { i = next; continue; }
    }
    kept.push(lines[i]!);
  }
  return kept.join("\n").trimEnd();
}

const block = `${START}\n\n${HEADING}\n\n| 表 |\n\n${END}`;
const pieces = ["", "", "   ", START, START, `  ${START}`, `    ${START}`, `\t${START}`, `${START}  `, END, END, `   ${END}`, `    ${END}`,
  `${START}\n\n${HEADING}`, `${START}\r\n${HEADING}\ntext\n${END}`, `${START}\n${HEADING}`, block, HEADING, HEADING, `  ${HEADING}`,
  "```", "```", "````", "~~~", "~~~~", "```js", "``` x", "   ```", "    ```", "\t```", "``", "`~`", "```` ", "文字", "| a | b |", "x\r", "\r", "```\r"];

test("the block comes out and everything else stays, whatever surrounds it", () => {
  assert.equal(stripAcceptanceBlock(`正文\n\n${block}\n`), "正文");
  assert.equal(stripAcceptanceBlock(`前\n${block}\n后`), "前\n后");
  assert.equal(stripAcceptanceBlock(`\`\`\`\n${block}\n\`\`\``), `\`\`\`\n${block}\n\`\`\``, "inside a code block it is the author's");
  assert.equal(stripAcceptanceBlock(`\`\`\`\n${block}`), "```", "an opening that is never closed hides nothing");
  assert.equal(stripAcceptanceBlock(`${START}\n${HEADING}\n没写结束`), `${START}\n${HEADING}\n没写结束`);
  assert.equal(stripAcceptanceBlock(`${START}\n别的话\n${END}`), `${START}\n别的话\n${END}`);
  assert.equal(stripAcceptanceBlock(`正文\r\n${block.replaceAll("\n", "\r\n")}\r\n后\r\n`), "正文\r\n后");
});

test("twenty thousand made-up bodies read the same as before", () => {
  let state = 1, stripped = 0;
  const next = (n: number) => { state = (state * 48271) % 2147483647; return state % n; };
  for (let i = 0; i < 20_000; i++) {
    const body = Array.from({ length: next(24) }, () => pieces[next(pieces.length)]).join(next(4) ? "\n" : "\r\n");
    const want = reference(body);
    assert.equal(stripAcceptanceBlock(body), want, JSON.stringify(body));
    if (want !== body.trimEnd()) stripped++;
  }
  assert.ok(stripped > 1000, `only ${stripped} of them held a block`);
});

const fill = (unit: string, size = 65536) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
/** Seconds each on the quadratic readings, milliseconds now; the bound is wide so that a slow machine is not what fails it. */
const quick = (name: string, run: () => unknown) => {
  const started = performance.now();
  run();
  const took = performance.now() - started;
  assert.ok(took < 1000, `${name} took ${took.toFixed(0)} ms`);
};

test("no 64 KB body takes long", () => {
  for (const [name, body] of Object.entries({
    "openings never closed": fill("```x\n"),
    "openings and closings": fill("```\n"),
    "markers never ended": fill(`${START}\n${HEADING}\n`),
    "markers then blank lines": fill(`${START}\n`, 30_000) + fill("\n", 35_536),
    "one long run then openings": `${"`".repeat(32_000)}\n${fill("```\n", 33_000)}`,
    "one line": "`".repeat(65_536),
  })) quick(name, () => stripAcceptanceBlock(body));
});

test("a fence line the pattern cannot finish is given up at once", () => {
  for (const [mark, odd] of [["`", "\r"], ["~", "\u2028"]] as const) {
    const line = `${mark.repeat(32_768)}${"a".repeat(32_768)}${odd}b`;
    quick("acceptance list", () => assert.deepEqual(acceptanceLayout(line).items, [line]));
  }
  // Such a line opens no fence, so the list after it is still read.
  assert.deepEqual(acceptanceLayout("```a\rb\n- 一\n- 二").items, ["```a\rb\n- 一\n- 二"]);
  assert.deepEqual(acceptanceLayout("```\n- 不算\n```\n1. 一").items, ["一"]);
});
