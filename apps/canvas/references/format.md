# 文件怎么写

## 文件夹

```
canvas.json          位置表
Main.dc.html         一块画板；放在子目录里也行
assets/…             图片、视频、字体
.canvas/             版本、说过的话、人在看哪儿、截图。程序管，不用手改，不进 git
```

文件名用字母、数字、汉字、`-`、`_`。文件在而位置表里没有的，会自动找个空位放上。

## 位置表

```json
{
  "v": 3,
  "title": "退款改版",
  "pages": [{ "id": "p1", "name": "讲清楚" }, { "id": "p2", "name": "原型" }],
  "boards": { "Main.dc.html": { "x": 0, "y": 0, "w": 1280, "h": 720, "title": "退款要走三步", "page": "p1" } },
  "order": ["Main.dc.html"],
  "notes": { "t1": { "kind": "title1", "x": 0, "y": -150, "text": "现在怎么走", "size": 44 } },
  "launch": { "view": "canvas", "file": "Main.dc.html" }
}
```

- `boards` 每块：`x y w h` 是墙上的位置和大小，画板内容就按 `w × h` 画，超出的看不见。`title` 必须有。可选：`page`；`is_interactive: true`（名字旁边出现“在这里用”）；`radius`；`frameless: true`（不要边和底）；`locked: true`；`print: "a4"`（或 `"a4-wide"`，存成 PDF 时按纸分页，墙上画出断在哪）；`guides: [{ "kind": "columns", "count": 12, "gutter": 24, "margin": 48 }]`（也有 `rows`、`grid`）。
- `order` 靠后的在上面。`launch.file` 是打开时先看的那块。
- `pages` 可以没有；没写 `page` 的都算第一页。
- `notes` 是直接放在墙上的东西，`kind` 有：

| kind | 用来 | 自己的字段 |
| --- | --- | --- |
| `title1` | 一排的大标题 | `text size color`，`maxW` 限宽 |
| 不写 | 便签 | `text w fill color size bold` |
| `section` | 圈住一片，挪它里面的跟着走 | `w h name color` |
| `rect` `oval` | 方框、圆 | `w h color weight` |
| `line` `arrow` | 线、箭头 | `w h from color weight`；`from` 是起点在哪个角：`tl tr bl br` |
| `pen` | 手画 | `w h d color weight` |
| `image` `video` | 图片、视频 | `src`（`assets/…`）`w h alt` |
| `link` | 链接 | `href title w h` |

颜色写名字：`gray red orange green teal blue purple pink`。

## 画板

最简单的就是一个普通 HTML 文件，行内样式。**能让人直接改字、改颜色的，是写在文件里的字和行内样式**；脚本算出来的字，人改不了。所以能写死的就写死。

```html
<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>退款要走三步</title>
<style>body{margin:0} .step{border:1px solid #d6d9df;border-radius:10px;padding:16px}</style></head>
<body>
<div style="width:1280px;height:720px;box-sizing:border-box;padding:48px;background:#fff;color:#1a1d24;font:16px/1.6 system-ui,'PingFang SC',sans-serif">
  <h1 style="margin:0 0 24px;font-size:30px">退款要走三步，第二步常卡住</h1>
  …
</div>
</body></html>
```

最外面一个铺满的盒子是这块的底；人点它，等于点这块。带 `data-group` 的盒子是人合成的一组，改它里面的，别拆掉它。画成滚到一半的列表，在那个框上写 `data-scrolled`：框外看不见的字就不算毛病。图片用 `assets/x.png` 这样的相对路径。外面的网址打不开，Google 字体除外。

### 能点能用的原型

同一个文件里放一个 `<x-dc>` 和一段逻辑：

```html
<body><x-dc>
<helmet><style>body{margin:0}</style></helmet>
<div style="padding:24px;color:{{ ink }}">
  <h1>还剩 {{ left }} 件</h1>
  <sc-for list="{{ rows }}" as="row">
    <button onClick="{{ row.done }}">{{ row.name }}</button>
  </sc-for>
  <sc-if value="{{ empty }}"><p>都办完了</p></sc-if>
  <a href="Next.dc.html">下一块</a>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"ink":{"editor":"color","default":"#1a1d24","label":"字色"}}'>
class Component extends DCLogic {
  state = { rows: ["核对", "退钱"] };
  renderVals() {
    const { rows } = this.state;
    return { ink: this.props.ink, left: rows.length, empty: !rows.length,
      rows: rows.map(name => ({ name, done: () => this.setState({ rows: rows.filter(one => one !== name) }) })) };
  }
}
</script></body>
```

- `{{ }}` 里只能写名字和点（`row.name`），不能写算式；要算的在 `renderVals` 里算好。
- `<sc-for list as>` 里有 `$index`；`<sc-if value>`；`<dc-import name="Card" title="…">` 把 `Card.dc.html` 放进来，属性当作它的 `this.props`。
- 事件写 `onClick="{{ 名字 }}"`。`componentDidMount`、`componentDidUpdate`、`componentWillUnmount` 都有。
- `data-props` 里声明的，会成为旁边面板里的“调节”：`editor` 有 `color`、`boolean`、`range`（`min max step unit`）、`enum`（`options`）、`text`。
- 链接写画板的文件名，演示时就跳到那块。不用这套写法时，普通 `<script>` 也能跑。

格式和 Claude 的 Design 画布的文件是同一种排法，文件夹两边能互相拿去用；这里没有它的设计系统组件。
