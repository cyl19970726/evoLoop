// What the check says to the one who drew.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chrome, findChrome } from "../src/picture/chrome.mjs";
import { tellFaults } from "../src/picture/check.mjs";
import { Folder } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { fresh } from "./kit.mjs";

test("a Chrome that does not come up is told with what it said for itself", { skip: process.platform === "win32" ? "a shell script stands in for it" : false }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "no-chrome-")), program = join(dir, "chrome");
  try {
    await writeFile(program, "#!/bin/sh\necho 'FATAL: the bus did not reply' >&2\ni=0; while [ $i -le 40 ]; do echo \"#$i\" >&2; i=$((i+1)); done\nexit 3\n", { mode: 0o755 });
    await assert.rejects(Chrome.start({ CANVAS_CHROME: program }), error => error.code === "NO_CHROME" && /^Chrome 起不来（[^\n]+）\n(它退出了：3\n)?Chrome 自己说的：\nFATAL: the bus did not reply\n#29\n[\s\S]*#40$/.test(error.message));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the same fault in many places is one line that says how many and where; others stay one by one", () => {
  const pale = (n, at) => ({ file: `${n}.dc.html`, n, kind: "看不清", say: `“${at}” 对比只有 2.3，要 4.5`, el: "0.1", like: "#aaaaaa 的字在 #ffffff 上，对比只有 2.3，要 4.5", at });
  const lines = tellFaults([pale(1, "甲"), { file: "1.dc.html", n: 1, kind: "切断", say: "“长” 被切掉了一截" }, pale(1, "乙"), pale(3, "丙"), { ...pale(3, "丁"), like: "#bbbbbb 的字在 #ffffff 上，对比只有 1.9，要 4.5" }]);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^看不清：#aaaaaa .*一共 3 处，在第 1、3 块；比如第 1 块（1\.dc\.html，元素 0\.1）“甲”$/);
  assert.match(lines[1], /第 1 块（1\.dc\.html） 切断：“长” 被切掉了一截/);
  assert.match(lines[2], /第 3 块（3\.dc\.html，元素 0\.1） 看不清：“丁”/);
});

test("words on a field of colour laid under them are judged by that field, also when it is drawn; large figures close to their caption do not collide", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const dir = await fresh(), page = inside => `<!doctype html>\n<html><body><div style="width:800px;height:500px;position:relative;font:16px sans-serif;background:#fff">${inside}</div></body></html>\n`, word = color => `<h1 style="position:absolute;left:40px;top:40px;margin:0;color:${color}">退款</h1>`, field = color => `<div style="position:absolute;left:0;top:0;width:800px;height:200px;background:${color}"></div>`, drawn = color => `<svg width="800" height="500" style="position:absolute;left:0;top:0"><rect width="800" height="200" fill="${color}"></rect></svg>`;
  const files = { "Field.dc.html": page(field("#0b3b8c") + word("#fff")), "Drawn.dc.html": page(drawn("#0b3b8c") + word("#fff")), "Pale.dc.html": page(field("#eef") + word("#fff")), "Dim.dc.html": page(drawn("#0b3b8c") + word("#123")), "Bare.dc.html": page(word("#fff")), "Through.dc.html": page(field("#0b3b8c;pointer-events:none") + word("#fff;pointer-events:none")), "Big.dc.html": page(`<b style="display:block;font-size:20px">一周</b><b style="display:block;font-size:92px;line-height:1.05">24</b><span style="font-size:20px">原来 60</span>`), "Over.dc.html": page(`<b style="position:absolute;left:0;top:0;font-size:40px">一周退款</b><b style="position:absolute;left:0;top:16px;font-size:40px">二十四单</b>`) };
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "查", pages: [], notes: {}, order: Object.keys(files), boards: Object.fromEntries(Object.keys(files).map((name, i) => [name, { x: i * 900, y: 0, w: 800, h: 500, title: name }])) }));
  const service = await serve(await Folder.open(dir));
  try { const all = await service.studio.check(), of = kind => all.filter(one => one.kind === kind).map(one => one.file).sort(); assert.deepEqual(of("看不清"), ["Bare.dc.html", "Dim.dc.html", "Pale.dc.html"]); assert.deepEqual(of("叠字"), ["Over.dc.html"]); } finally { await service.close(); }
});

test("words that run over the edge of their card are told, whichever edge; a label set on the edge on purpose is not", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const dir = await fresh(), page = inside => `<!doctype html>\n<html><body><div style="width:800px;height:500px;position:relative;font:17px/32px sans-serif;background:#fff;color:#111">${inside}</div></body></html>\n`, card = (inside, more = "") => `<div style="position:absolute;left:100px;top:100px;width:200px;height:100px;box-sizing:border-box;padding:0 16px;${more}">${inside}</div>`;
  const files = {
    "Below.dc.html": page(card("<p style=\"margin:0\">甲<br>乙<br>丙<br>丁</p>", "background:#fbe3d3")),
    "Middle.dc.html": page(card("<p style=\"margin:0\">甲<br>乙<br>丙<br>丁</p>", "border:1px solid #888;display:flex;align-items:center")),
    "Label.dc.html": page(card("<b style=\"position:absolute;left:20px;top:-22px\">放在边上的牌子</b><p style=\"margin:0\">甲<br>乙</p>", "background:#fbe3d3")),
    "Tight.dc.html": page(card("<b style=\"display:block;font-size:92px;line-height:100px\">24</b>", "background:#fbe3d3")),
    "Loose.dc.html": page(card("<p style=\"margin:0\">没有边的一段<br>乙<br>丙<br>丁</p>")),
    // Large figures set close: their line reaches over the edge of the board and of the card that hides what goes over it, the letters do not.
    "Figure.dc.html": page(`<b style="position:absolute;left:400px;top:6px;font-size:150px;line-height:.8">24</b>${card("<b style=\"display:block;font-size:110px;line-height:.86\">24</b>", "background:#fbe3d3;overflow:hidden")}`),
    "Capitals.dc.html": page('<b style="position:absolute;left:400px;top:-30px;font-size:100px;line-height:1;text-transform:uppercase">ace</b>'), "Small.dc.html": page('<b style="position:absolute;left:400px;top:-20px;font-size:100px;line-height:1;font-variant:small-caps">bdl</b>'), "High.dc.html": page('<b style="position:absolute;left:400px;top:-14px;font-size:60px;line-height:1">国</b>'), "Cut.dc.html": page(card("<b style=\"display:block;margin-top:-20px;font-size:60px;line-height:1\">国</b>", "background:#fbe3d3;overflow:hidden")),
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "查", pages: [], notes: {}, order: Object.keys(files), boards: Object.fromEntries(Object.keys(files).map((name, i) => [name, { x: i * 900, y: 0, w: 800, h: 500, title: name }])) }));
  const service = await serve(await Folder.open(dir));
  try { const told = await service.studio.check(), all = told.filter(one => one.kind === "撑破"); assert.deepEqual(all.map(one => one.file).sort(), ["Below.dc.html", "Middle.dc.html"]); assert.deepEqual(told.filter(one => /出框|切断/.test(one.kind)).map(one => [one.file, one.kind, /上边/.test(one.say)]).sort(), [["Capitals.dc.html", "出框", true], ["Cut.dc.html", "切断", true], ["High.dc.html", "出框", true]]); assert.match(all.find(one => one.file === "Below.dc.html").say, /“丁” .*下边/); } finally { await service.close(); }
});

test("words close to one edge of the card they are seen on are told, and columns that miss each other by a little", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const dir = await fresh(), page = inside => `<!doctype html>\n<html><body><div style="width:800px;height:500px;position:relative;font:24px/32px sans-serif;background:#fff;color:#111">${inside}</div></body></html>\n`, words = (top, more = "") => `<p style="position:absolute;left:130px;top:${top}px;margin:0${more}">甲乙丙<br>丁戊己</p>`, card = '<div style="position:absolute;left:100px;top:100px;width:300px;height:120px;background:#fbe3d3"></div>';
  const files = {
    // The card is no parent of the words; the same with one drawn as a picture, where the words end at that place in any font.
    "Low.dc.html": page(card + words(157)), "Drawn.dc.html": page(`<svg width="800" height="500" style="position:absolute;inset:0"><rect x="100" y="100" width="300" height="120" fill="#fbe3d3"/><text x="396" y="165" font-size="24" text-anchor="end">甲乙丙</text></svg>`),
    "Middle.dc.html": page(card + words(128)), "Label.dc.html": page('<b style="position:absolute;left:100px;top:100px;padding:2px 6px;background:#fbe3d3">甲乙</b>'),
    // The same room all round, though the letters hang low; and a drawing shown at half its size, which has its room at half as well.
    "Hang.dc.html": page('<b style="position:absolute;left:100px;top:100px;padding:2px 8px;background:#fbe3d3">page</b>'),
    "Half.dc.html": page('<div style="position:absolute;left:100px;top:100px;width:300px;height:400px;padding:16px;box-sizing:border-box;background:#fbe3d3;transform:scale(.5);transform-origin:0 0;font-size:32px;line-height:36px">甲乙丙</div><svg viewBox="0 0 600 240" width="300" height="120" style="position:absolute;left:400px;top:100px"><rect width="600" height="240" fill="#fbe3d3"/><text x="16" y="130" font-size="32">甲乙丙</text></svg>'),
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const boards = { "Low.dc.html": [0, 0], "Drawn.dc.html": [900, 0], "Middle.dc.html": [0, 700], "Label.dc.html": [960, 700], "Hang.dc.html": [0, 1400], "Half.dc.html": [900, 1400] };
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "查", pages: [], notes: {}, order: Object.keys(files), boards: Object.fromEntries(Object.entries(boards).map(([name, [x, y]]) => [name, { x, y, w: 800, h: 500, title: name }])) }));
  const service = await serve(await Folder.open(dir));
  try {
    const all = await service.studio.check(), of = kind => all.filter(one => one.kind === kind);
    assert.deepEqual(of("贴边").map(one => [one.file, /下边|右边/.exec(one.say)?.[0]]).sort(), [["Drawn.dc.html", "右边"], ["Low.dc.html", "下边"]]);
    assert.deepEqual(of("没对齐").map(one => [one.file, /差 (\d+)/.exec(one.say)?.[1]]), [["Label.dc.html", "60"]]); assert.ok([...of("贴边"), ...of("没对齐")].every(one => !one.blocking));
  } finally { await service.close(); }
});

test("a board of nothing but words in boxes is told; cells one can count, bars, lines between things, a picture are pictures; a screen is what it is", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const dir = await fresh(), card = (x, text, look = "") => `<div style="position:absolute;left:${x}px;top:120px;width:200px;height:160px;background:#eef;${look}"><b>${text}</b><p>说一句</p></div>`, cards = card(40, "甲") + card(280, "乙") + card(520, "丙"), page = inside => `<!doctype html>\n<html><body><div style="width:800px;height:500px;position:relative;font:16px sans-serif;background:#fff"><h1>一个结论</h1>${inside}</div></body></html>\n`;
  const files = { "Words.dc.html": page(cards), "Icons.dc.html": page(`${cards}<svg width="24" height="24" style="position:absolute;left:600px;top:20px"><circle cx="12" cy="12" r="10"></circle></svg><div style="position:absolute;left:0;top:300px;width:800px;height:200px;background:#0b3b8c"></div>`),
    "Cells.dc.html": page(cards + Array.from({ length: 20 }, (_, i) => `<i style="position:absolute;left:${40 + i * 30}px;top:340px;width:24px;height:24px;background:#0b3b8c"></i>`).join("")), "Arrows.dc.html": page(`${cards}<svg width="0" height="0"><defs><marker id="m"><path d="M0 0L9 4L0 8z"/></marker></defs></svg>${[0, 1, 2, 3].map(i => `<svg viewBox="0 0 40 16" style="position:absolute;left:${100 + i * 120}px;top:300px;width:40px;height:16px"><path d="M2 8H34" stroke="#333" marker-end="url(#m)"></path></svg>`).join("")}`), "Lines.dc.html": page(`${cards}<svg width="800" height="500" style="position:absolute;inset:0"><path d="M240 200H280M480 200H520" stroke="#333" stroke-width="2"></path><path d="M140 280V400H620V280" fill="none" stroke="#333" stroke-width="2"></path></svg>`),
    "Screen.dc.html": page(`${cards}<button>退款</button>`), "Phone.dc.html": page(cards) };
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "查", pages: [], notes: {}, order: Object.keys(files), boards: Object.fromEntries(Object.keys(files).map((name, i) => [name, { x: i * 900, y: 0, w: name[0] === "P" ? 390 : 800, h: 500, title: name }])) }));
  const service = await serve(await Folder.open(dir));
  try { const all = (await service.studio.check()).filter(one => one.kind === "没有图"); assert.deepEqual(all.map(one => one.file).sort(), ["Icons.dc.html", "Words.dc.html"]); assert.ok(all.every(one => !one.blocking)); } finally { await service.close(); }
});
test("a line that lies whole under a filled box is told, so are words half under one, unless a veil lies between; one that is seen is not; a list drawn half way down is no fault, words cut off are", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const dir = await fresh(), page = inside => `<!doctype html>\n<html><body><div style="width:800px;height:500px;position:relative;font:16px sans-serif;background:#fff">${inside}</div></body></html>\n`;
  const line = `<svg width="800" height="500" style="position:absolute;inset:0"><path d="M200 150H400" fill="none" stroke="#333" stroke-width="2"></path></svg>`, area = `<div style="position:absolute;left:40px;top:60px;width:700px;height:300px;background:#eef"></div>`, box = `<div style="position:absolute;left:80px;top:120px;width:140px;height:60px;background:#fff">甲</div>`;
  const rows = Array.from({ length: 20 }, (_, i) => `<p style="height:40px;margin:0">第 ${i} 行</p>`).join(""), list = more => `<div${more} style="height:220px;overflow:hidden"><div style="margin-top:-90px">${rows}</div></div>`;
  const files = { "Under.dc.html": page(line + area + box), "Over.dc.html": page(area + line + box), "Half.dc.html": page(list(" data-scrolled")), "Cut.dc.html": page(list("")),
    "Bar.dc.html": page(`<div style="position:absolute;left:40px;top:300px;padding:14px 40px;background:#15803d;color:#fff">我来接</div><div style="position:absolute;left:20px;top:325px;width:400px;height:90px;background:#111;color:#fff;padding-top:50px">提醒</div>`), "Sheet.dc.html": page(`<p style="margin:0">底下的一页，讲订单的</p><div style="position:absolute;inset:0;background:rgba(0,0,0,.5)"></div><div style="position:absolute;left:60px;top:10px;width:300px;height:200px;background:#fff">盖在上面的一张</div>`),
    "Label.dc.html": page(`<p style="position:absolute;left:100px;top:100px;margin:0;line-height:24px;text-align:center">做成凳子<br>才算学完</p><b style="position:absolute;left:90px;top:124px;width:90px;height:26px;background:#ffd23f">少 12 人</b>`) };
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "查", pages: [], notes: {}, order: Object.keys(files), boards: Object.fromEntries(Object.keys(files).map((name, i) => [name, { x: i * 900, y: 0, w: 800, h: 500, title: name }])) }));
  const folder = await Folder.open(dir), service = await serve(folder);
  try { const said = {}, all = await service.studio.check(); for (const { file, kind, blocking } of all) if (blocking) (said[file] ??= new Set()).add(kind); assert.deepEqual(Object.keys(said).sort(), ["Cut.dc.html", "Under.dc.html"], JSON.stringify(all.filter(one => one.file === "Sheet.dc.html"))); assert.deepEqual([...new Set(all.filter(one => one.kind === "盖住").map(one => one.file))].sort(), ["Bar.dc.html", "Label.dc.html"]); assert.deepEqual([...said["Under.dc.html"]], ["线没了"]);
    const cut = all.filter(one => one.file === "Cut.dc.html").map(one => one.say); assert.ok(cut.some(say => /^“第 2 行” 上边被切掉 \d+px$/.test(say)) && cut.some(say => /^“第 0 行”等 \d+ 处 整个看不见：.*data-scrolled/.test(say)), cut.join("\n")); assert.match(all.find(one => one.kind === "盖住").say, /“我来接” 有一截被“提醒”那一块盖住了/); }
  finally { await service.close(); }
});

test("Chrome that says nothing for half a minute: told with what it was asked", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async t => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const chrome = await Chrome.start();
  try {
    await chrome.page({ width: 300, height: 200 }, async page => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const never = assert.rejects(page.run("new Promise(() => {\n  /* a script without an end */ })"), /三十秒了（没有回话的是 Runtime\.evaluate new Promise\(\(\) => \{ \/\* a script/);
      t.mock.timers.tick(30_000); t.mock.timers.reset(); await never;
    });
  } finally { await chrome.close(); }
});
