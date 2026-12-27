// One board as a text: an edit stays a cut in it, a person's and an agent's edits are put together, and the index that says where each board stands.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as change from "../src/board/change.mjs";
import { follower } from "../src/board/follow.mjs";
import * as format from "../src/board/format.mjs";
import * as merging from "../src/board/merge.mjs";
import * as parsing from "../src/board/parse.mjs";
import { board, idOf } from "./kit.mjs";

const source = { ...parsing, ...change, ...merging };

test("an edit is a cut in the text: everything else stays byte for byte", () => {
  const html = board(), h1 = idOf(html, "h1"), p = idOf(html, "p");
  assert.equal(source.setInner(html, h1, "退款三步"), html.replace(">退款<", ">退款三步<"));
  assert.equal(source.setStyle(html, h1, { color: "blue" }), html.replace("color: #111", "color: blue"));
  assert.equal(source.setStyle(source.setStyle(html, p, { color: "blue" }), p, { color: null }), html, "a style put on and taken off leaves nothing");
  assert.ok(!source.remove(html, p).includes("12"));
  assert.equal(source.setAttr(html, h1, "title", "说 \"好\" & <b>").match(/title="([^"]*)"/)[1], "说 &quot;好&quot; &amp; &lt;b>".replace("<b>", "&lt;b>"));
});

test("markup that is not tidy is still read as a browser would", () => {
  const html = `<body><!-- <h1>not this</h1> --><ul><li>甲<li>乙</ul><script>if (a < b) document.write("<h1>nor this</h1>")</script><br><img src=a.png><p>x</body>`, doc = source.parse(html);
  assert.ok(!source.find(doc.root, el => el.tag === "h1"));
  assert.equal([...source.walk(doc.root)].filter(el => el.tag === "li").length, 2);
  for (const el of source.walk(doc.root)) assert.ok(el.start <= el.openEnd && el.openEnd <= el.end, el.tag);
});

test("two edits in different places are put together, in the same place they are not", () => {
  const base = board(), mine = source.setInner(base, idOf(base, "h1"), "退款三步"), theirs = base.replace("<b>12</b>", "<b>13</b>");
  const both = source.merge(base, mine, theirs);
  assert.ok(both.includes("退款三步") && both.includes("<b>13</b>"));
  assert.equal(source.merge(base, mine, source.setInner(base, idOf(base, "h1"), "别的")), null);
  // Asked to take the person's: only the place both touched is theirs, the rest of what the agent wrote stays.
  assert.equal(source.merge(base, mine, source.setInner(theirs, idOf(base, "h1"), "别的"), true), both);
  assert.equal(source.merge(base, base, theirs), theirs);
});

test("whatever two do to one list at the same time, nothing lands on the wrong card, though cards share their looks, a phrase and a state", () => {
  let seed = 777;
  const any = n => (seed = seed * 48271 % 2147483647) % n, look = "color: #111; top: 1px; left: 2px";
  const html = cards => `<div>${cards.map(card => `<section style="${card.look}"><h3>${card.name}</h3><p>${card.text}</p><i>${card.state}</i></section>`).join("\n")}</div>`;
  const fresh = n => Array.from({ length: n }, (_, k) => ({ name: `第${k}步`, text: `先找到第${k}步的单子，再打款`, state: any(2) ? "未完成" : "已完成", look }));
  const read = text => [...text.matchAll(/<section style="([^"]*)"><h3>([^<]*)<\/h3><p>([^<]*)<\/p><i>([^<]*)<\/i><\/section>/g)].map(([, look, name, text, state]) => ({ look, name, text, state }));
  const cases = new Set(); let whole = 0;
  for (let round = 0; round < 6000; round++) {
    const cards = fresh(2 + any(4)), work = (who, times) => {
      // One that takes a card away and puts a like one in its place has, as far as the text says, written it anew: not both here.
      const list = cards.map(card => ({ ...card })), last = 4 + any(2);
      while (times--) {
        const at = any(list.length || 1), card = list[at], what = any(5) === 4 ? last : any(4);
        if (!card) continue;
        if (what === 0) card.state = card.state === "未完成" ? "已完成" : "未完成"; else if (what === 1) card.look = who === "人" ? card.look.replace("1px", "9px") : card.look.replace("2px", "8px");
        else if (what === 2) card.text = who === "人" ? card.text.replace("先找", "人找") : card.text.replace("打款", "机款");
        else if (what === 3) list.splice(any(list.length), 0, ...list.splice(at, 1)); else if (what === 4) list.splice(at, 1);
        else list.splice(at, 0, { name: `新${who}${times}`, text: "先找到单子，再打款", state: "未完成", look });
      }
      return list;
    };
    const mine = work("人", 1 + any(2)), theirs = work("机", 1 + any(3)), [base, a, b] = [cards, mine, theirs].map(html);
    if (a === b || cases.has(base + a + b)) continue;
    cases.add(base + a + b);
    for (const first of [false, true]) {
      const both = source.merge(base, a, b, first), about = `${first}\n${base}\n${a}\n${b}\n${both}`;
      if (both === null) continue;
      whole++;
      const found = read(both), of = (list, name) => list.filter(one => one.name === name);
      assert.equal(found.length, both.split("<section").length - 1, about);
      for (const was of cards) {
        const [me] = of(mine, was.name), [it] = of(theirs, was.name), own = of(found, was.name);
        if (!me) { assert.equal(own.length, 0, about); continue; }
        if (!it && !own.length) { assert.deepEqual(me, was, about); continue; }
        assert.equal(own.length, 1, about); assert.ok(own[0].text.includes(was.name), about);
        // The person's stands; the agent's is there as well, or, only where the person's is put first, is not.
        for (const what of ["state", "text", "look"]) {
          if (me[what] === was[what]) assert.ok(own[0][what] === it?.[what] || first && own[0][what] === was[what], about);
          else if (what === "state" || !it || it[what] === was[what]) assert.equal(own[0][what], me[what], about);
          else assert.ok(own[0][what].includes(what === "text" ? "人找" : "9px"), about);
        }
      }
    }
  }
  assert.ok(cases.size > 5000 && whole > cases.size / 2, `${whole} of ${cases.size} put together`);
  // Different words of one text, different sides of one style: both stay.
  const base = html(fresh(3));
  assert.equal(source.merge(base, base.replace("先找到第1步", "人找到第1步"), base.replace("第1步的单子，再打款", "第1步的单子，再机款")), base.replace("先找到第1步的单子，再打款", "人找到第1步的单子，再机款"));
  assert.equal(source.merge(base, base.replace("1px", "9px"), base.replace("2px", "8px")), base.replace("1px; left: 2px", "9px; left: 8px"));
  // One card is moved while the other's state is set: which of the two the state is for cannot be told, so it is asked.
  const two = [["收单", "未完成"], ["打款", "未完成"]].map(([name, state]) => ({ name, text: "再打款", state, look }));
  assert.equal(source.merge(html(two), html([two[1], two[0]]), html([two[0], { ...two[1], state: "已完成" }])), null);
  // Moved and reworded by the agent: with the person's put first it would stand twice, or not at all. Then it is the whole board, not a guess.
  const p = (...all) => `<div>${all.map(one => `<p>${one}</p>`).join("")}</div>`;
  assert.equal(source.merge(p("标题", "正文", "末尾"), p("人标题", "正文", "末尾"), p("正文", "机标题", "末尾"), true), null);
  assert.equal(source.merge(p("三天到账", "核对", "联系"), p("三天到账", "核对", "联系", "人加的"), p("核对", "联系", "三天内到账"), true), null);
  // The agent's new one, elsewhere, stays with the person's title.
  assert.equal(source.merge(p("标题", "正文"), p("人标题", "正文"), p("机标题", "正文", "机加的"), true), p("人标题", "正文", "机加的"));
  // Items that are not closed: the colour of the one taken away does not go to the next.
  assert.equal(source.merge("<ul><li>甲<li>乙</ul>", '<ul><li class="red">甲<li>乙</ul>', "<ul><li>乙</ul>"), null);
});

test("what was spoken of is followed also when it says something else now; what cannot be told apart is not guessed", () => {
  const page = (...all) => `<div class="a">${all.map(one => `<p>${one}</p>`).join("")}</div>`, went = (was, now, n) => { const all = html => [...parsing.parse(html).byId.values()].filter(el => el.tag === "p"), found = follower(was, now)(all(was)[n].id), i = found ? all(now).findIndex(el => el.id === found.id) : -1; return found ? found.changed ? `${i} changed` : `${i}` : "gone"; };
  const was = page("退款三天到账", "这一段说的是谁来核对", "联系我们");
  for (const [now, expected] of [
    [page("加一", "加二", "退款三天到账", "这一段说的是谁来核对", "联系我们"), "3"],
    // Said another way, with more put in above it: by its words, though the ones round it were styled anew.
    [page("加一", "加二", "退款三天到账", "谁来核对，这一段说清楚", "联系我们"), "3 changed"], [page("加一", "加二", "退款三天到账", "谁来核对，这一段说清楚", "联系我们").replaceAll("<p>", '<p class="big">'), "3 changed"],
    // Nothing in it is as it was: between the two that stayed there is one place for it. With more in that place nobody can tell; nor when it is gone.
    [page("加一", "退款三天到账", "财务点头才算", "联系我们"), "2 changed"], [page("退款三天到账", "加一", "加二", "财务点头才算", "联系我们"), "gone"], [page("加一", "加二", "退款三天到账", "联系我们"), "gone"], [page("加一", "联系我们"), "gone"],
    // As many as there were, and none like it: that is no proof, least of all with two put in where two were.
    [page("加一", "加二", "联系我们", "财务点头才算"), "gone"], [page("加一", "加二", "联系我们", "谁来核对，这一段说清楚"), "gone"],
    // Moved into another box, and to the end.
    [`${page("退款三天到账", "联系我们")}<section><p>这一段说的是谁来核对</p></section>`, "2"], [page("联系我们", "退款三天到账", "这一段说的是谁来核对"), "2"],
  ]) assert.equal(went(was, now, 1), expected, now);
  // Several that say the same: the second is the second, also when only it was written anew; with one left nobody can tell which it was.
  const same = page("甲", "打开", "打开", "乙"); assert.deepEqual([went(same, page("加一", "甲", "打开", "打开", "乙"), 2), went(same, page("加一", "甲", "打开", "点这里", "乙"), 2), went(same, page("加一", "甲", "点这里", "打开", "乙"), 2), went(same, page("甲", "打开", "乙"), 2)], ["3", "3 changed", "3", "gone"]);
  // A picture says how it is written.
  // Figures taken anew say nothing alike; in a table the column tells which is which, as long as the row is the same one and has as many cells.
  const table = (...cells) => `<table><tr><th>店</th><th>单</th><th>人</th></tr><tr>${cells.map(cell => `<td>${cell}</td>`).join("")}</tr></table>`, cell = (now, n) => { const all = html => [...parsing.parse(html).byId.values()].filter(el => el.tag === "td"), was = table("东门店", "12", "34"), there = follower(was, now)(all(was)[n].id); return there ? `${all(now).findIndex(el => el.id === there.id)}${there.changed ? " changed" : ""}` : "gone"; };
  assert.deepEqual([cell(table("东门店", "15", "58"), 1), cell(table("东门店", "15", "58"), 2), cell(table("东门店", "7", "15", "58"), 1)], ["1 changed", "2 changed", "gone"]);
  // The table has moved on by a week: the figure is out of it, and what stands in its column now is that of the next one.
  assert.deepEqual([cell(table("东门店", "34", "58"), 1), cell(table("东门店", "34", "58"), 2)], ["gone", "1"]);
  // One of two like ones is worded anew, all of them are given another look: the other one still says which is which.
  const dressed = (...all) => `<div>${all.map(one => `<b style="color:red">${one}</b>`).join("")}</div>`, plain = dressed("甲", "打开", "打开", "乙").replaceAll(' style="color:red"', ""), third = (now, n = 2) => { const all = html => [...parsing.parse(html).byId.values()].filter(el => el.tag === "b"), there = follower(plain, now)(all(plain)[n].id); return there ? all(now).findIndex(el => el.id === there.id) : -1; };
  assert.deepEqual([third(dressed("甲", "打开", "点这里打开它", "乙")), third(dressed("甲", "点这里打开它", "打开", "乙"), 1), third(dressed("甲", "登记", "核对", "乙"))], [2, 1, -1]);
  const drawn = extra => `<div>${extra}<svg><rect x="1" y="2" width="30"/><circle r="4"/></svg></div>`, id = [...parsing.parse(drawn("")).byId.values()].find(el => el.tag === "circle").id; assert.deepEqual(follower(drawn(""), drawn("<p>加</p><svg><circle r=\"9\"/></svg>"))(id)?.changed, false);
});

test("a piece is found again after someone wrote around it, and is not mistaken for another when it is gone", () => {
  const was = board(), p = idOf(was, "p"), more = was.replace("  <p>一共", "  <h2>新加的</h2>\n  <p>一共");
  assert.equal(source.refind(was, more, p), idOf(more, "p"));
  assert.notEqual(source.refind(was, more, p), p);
  assert.equal(source.refind(was, source.remove(was, p), p), null);
  // Many at once, four in a row with two of them alike, the first taken away: each finds itself, not its neighbour.
  const row = `<div>${["甲", "乙", "丙", "丙"].map(say => `<p>${say}</p>`).join("")}</div>`, all = html => [...source.walk(source.parse(html).root)].filter(el => el.tag === "p").map(el => el.id), left = source.remove(row, all(row)[0]);
  assert.deepEqual(all(row).map(source.finder(row, left)), [null, ...all(left)]);
});

test("the index is made whole and keeps what it does not know", () => {
  const { index, trouble } = format.readIndex({ v: 3, mine: 1, boards: { "a.html": { x: 5, y: 6, w: 100, h: 100, kept: true }, "gone.html": {} }, order: ["gone.html"] }, ["a.html", "new.html"]);
  assert.equal(index.mine, 1); assert.equal(index.boards["a.html"].kept, true);
  assert.deepEqual(index.order, ["a.html", "new.html"]);
  assert.equal(trouble.length, 2);
  assert.ok(!format.overlap(index.boards["a.html"], index.boards["new.html"]), "a board nobody placed is put where nothing is");
});

test("where headings stand side by side, the boards under one are read before those under the next", () => {
  const at = (x, y) => ({ x, y, w: 100, h: 100 }), head = (x, y) => ({ kind: "title1", x, y, text: "讲什么", size: 20 });
  // Two groups of two by two, side by side; under both a third one; a board above every heading.
  const boards = { "left3.html": at(0, 200), "right1.html": at(300, 50), "left1.html": at(0, 50), "right4.html": at(420, 200), "left2.html": at(120, 50), "right2.html": at(420, 50), "left4.html": at(120, 200), "right3.html": at(300, 200), "low1.html": at(0, 400), "low2.html": at(300, 400), "top.html": at(300, -200) };
  const index = { pages: [], order: Object.keys(boards), boards, notes: { b: head(300, 0), a: head(0, 0), c: head(0, 350) } };
  const wanted = ["top", "left1", "left2", "left3", "left4", "right1", "right2", "right3", "right4", "low1", "low2"].map(name => `${name}.html`);
  assert.deepEqual(format.reading(index), wanted);
  assert.deepEqual([...format.numbers(index)], wanted.map((file, i) => [file, i + 1]), "and so they are numbered");
  assert.deepEqual(format.reading({ ...index, notes: { a: head(0, 0), c: head(0, 350) } }).slice(0, 5), ["top.html", "left1.html", "left2.html", "right1.html", "right2.html"], "with one heading to a row it is row by row, as ever");
  // The right group is the shorter one and has another below it: that heading says nothing of what lies left of it.
  const short = { a1: at(0, 50), a2: at(120, 50), a3: at(0, 200), a4: at(120, 200), b1: at(300, 50), b2: at(420, 50), c1: at(300, 220), c2: at(420, 220) };
  assert.deepEqual(format.reading({ pages: [], order: Object.keys(short), boards: short, notes: { a: head(0, 0), b: head(300, 0), c: head(300, 170) } }), ["a1", "a2", "a3", "a4", "b1", "b2", "c1", "c2"]);
});

test("a board is called by the number its title starts with, and no two by the same", () => {
  const titles = ["67 · 谁来做", "3 步退款", "2.5 倍", "10:30 开会", "2 · 乙", "67 · 副本", "5、丙", "没有编号"], files = titles.map((_, i) => `b${i}.html`);
  const index = { pages: [], order: files, boards: Object.fromEntries(files.map((file, i) => [file, { x: i * 200, y: 0, w: 100, h: 100, title: titles[i] }])), notes: {} };
  assert.deepEqual([...format.numbers(index)], files.map((file, i) => [file, [67, 1, 3, 4, 2, 6, 5, 7][i]]), "read from left to right");
});
test("a board with things in one another by the thousand is read, each where it stands: what is changed on it damages nothing", () => {
  for (const deep of [600, 9000]) for (const tag of ["div", "span"]) {
    const html = format.blankBoard("深的", 600, 300, `\n${`<${tag}>`.repeat(deep)}里面${`</${tag}>`.repeat(deep)}<p>后面的话</p>\n`), { scope } = parsing.parse(html), ground = parsing.elements(scope).find(el => el.tag === "div"), all = [...parsing.walk(scope)], after = all.find(el => el.tag === "p");
    assert.deepEqual([ground.closeStart, after.parent === ground, parsing.words(ground)], [html.lastIndexOf("</div>"), true, "里面 后面的话"]);
    // Things go into one another as they stand in the file, and each ends where its own closing tag does.
    for (const el of all.filter(one => one.tag === tag && one !== ground)) assert.equal(html.slice(el.start, el.end).split(`<${tag}>`).length, html.slice(el.start, el.end).split(`</${tag}>`).length);
    assert.ok(all.length < 600, String(all.length));
  }
});
