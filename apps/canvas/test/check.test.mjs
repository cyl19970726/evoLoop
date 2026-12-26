// What the check says to the one who drew.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findChrome } from "../src/picture/chrome.mjs";
import { tellFaults } from "../src/picture/check.mjs";
import { Folder } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { fresh } from "./kit.mjs";

test("the same fault in many places is one line that says how many and where; others stay one by one", () => {
  const pale = (n, at) => ({ file: `${n}.dc.html`, n, kind: "看不清", say: `“${at}” 对比只有 2.3，要 4.5`, el: "0.1", like: "#aaaaaa 的字在 #ffffff 上，对比只有 2.3，要 4.5", at });
  const lines = tellFaults([pale(1, "甲"), { file: "1.dc.html", n: 1, kind: "切断", say: "“长” 被切掉了一截" }, pale(1, "乙"), pale(3, "丙"), { ...pale(3, "丁"), like: "#bbbbbb 的字在 #ffffff 上，对比只有 1.9，要 4.5" }]);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^看不清：#aaaaaa .*一共 3 处，在第 1、3 块；比如第 1 块（1\.dc\.html，元素 0\.1）“甲”$/);
  assert.match(lines[1], /第 1 块（1\.dc\.html） 切断：“长” 被切掉了一截/);
  assert.match(lines[2], /第 3 块（3\.dc\.html，元素 0\.1） 看不清：“丁”/);
});

test("a line that lies whole under a filled box is told, so are words half under one, unless a veil lies between; one that is seen is not; a list drawn half way down is no fault, words cut off are", { skip: findChrome() ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  if (process.platform === "linux") process.env.CANVAS_NO_SANDBOX = "1";
  const dir = await fresh(), page = inside => `<!doctype html>\n<html><body><div style="width:800px;height:500px;position:relative;font:16px sans-serif;background:#fff">${inside}</div></body></html>\n`;
  const line = `<svg width="800" height="500" style="position:absolute;inset:0"><path d="M200 150H400" fill="none" stroke="#333" stroke-width="2"></path></svg>`, area = `<div style="position:absolute;left:40px;top:60px;width:700px;height:300px;background:#eef"></div>`, box = `<div style="position:absolute;left:80px;top:120px;width:140px;height:60px;background:#fff">甲</div>`;
  const rows = Array.from({ length: 20 }, (_, i) => `<p style="height:40px;margin:0">第 ${i} 行</p>`).join(""), list = more => `<div${more} style="height:220px;overflow:hidden"><div style="margin-top:-90px">${rows}</div></div>`;
  const files = { "Under.dc.html": page(line + area + box), "Over.dc.html": page(area + line + box), "Half.dc.html": page(list(" data-scrolled")), "Cut.dc.html": page(list("")),
    "Bar.dc.html": page(`<div style="position:absolute;left:40px;top:300px;padding:14px 40px;background:#15803d;color:#fff">我来接</div><div style="position:absolute;left:20px;top:325px;width:400px;height:90px;background:#111;color:#fff;padding-top:50px">提醒</div>`), "Sheet.dc.html": page(`<p style="margin:0">底下的一页，讲订单的</p><div style="position:absolute;inset:0;background:rgba(0,0,0,.5)"></div><div style="position:absolute;left:60px;top:10px;width:300px;height:200px;background:#fff">盖在上面的一张</div>`) };
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "查", pages: [], notes: {}, order: Object.keys(files), boards: Object.fromEntries(Object.keys(files).map((name, i) => [name, { x: i * 900, y: 0, w: 800, h: 500, title: name }])) }));
  const folder = await Folder.open(dir), service = await serve(folder);
  try { const said = {}, all = await service.studio.check(); for (const { file, kind, blocking } of all) if (blocking) (said[file] ??= new Set()).add(kind); assert.deepEqual(Object.keys(said).sort(), ["Cut.dc.html", "Under.dc.html"], JSON.stringify(all.filter(one => one.file === "Sheet.dc.html"))); assert.deepEqual([...new Set(all.filter(one => one.kind === "盖住").map(one => one.file))], ["Bar.dc.html"]); assert.deepEqual([...said["Under.dc.html"]], ["线没了"]);
    const cut = all.filter(one => one.file === "Cut.dc.html").map(one => one.say); assert.ok(cut.some(say => /^“第 2 行” 上边被切掉 \d+px$/.test(say)) && cut.some(say => /^“第 0 行”等 \d+ 处 整个看不见：.*data-scrolled/.test(say)), cut.join("\n")); assert.match(all.find(one => one.kind === "盖住").say, /“我来接” 有一截被“提醒”那一块盖住了/); }
  finally { await service.close(); }
});
