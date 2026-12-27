# How the files are written

## The folder

```
canvas.json          where everything is
Main.dc.html         one board; may lie in a subfolder
assets/…             pictures, videos, fonts
.canvas/             versions, what was said, what the person is looking at, screenshots. The program's own: not edited by hand, not in git
```

File names take letters, digits, Chinese characters, `-` and `_`. A canvas holds plain files and plain folders: a link in it is not read, written or taken away, and the canvas says which one it is. A board that lies in the folder but not in the index is given an empty place by itself.

## The index

```json
{
  "v": 3,
  "title": "退款改版",
  "pages": [{ "id": "p1", "name": "讲清楚" }, { "id": "p2", "name": "原型" }],
  "boards": { "Main.dc.html": { "x": 0, "y": 0, "w": 1440, "h": 900, "title": "退款三步", "page": "p1" } },
  "order": ["Main.dc.html"],
  "notes": { "t1": { "kind": "title1", "x": 0, "y": -360, "text": "现在怎么走", "size": 120 } },
  "launch": { "view": "canvas", "file": "Main.dc.html" }
}
```

- `boards`, each: `x y w h` is place and size on the wall. Draw the board for exactly `w × h`; what goes past it is not seen. `title` is required: a short name, not the finding. Optional: `page`; `is_interactive: true` (puts “在这里用” beside the name, so that people can click through it); `radius`; `frameless: true` (no edge, no ground); `locked: true`; `print: "a4"` or `"a4-wide"` (cut into sheets as a PDF, the wall shows where); `guides: [{ "kind": "columns", "count": 12, "gutter": 24, "margin": 48 }]`, also `rows` and `grid`.
- `order`: later ones lie on top. `launch.file` is the board looked at first.
- `pages` may be left out. A board without `page` is on the first one.
- `notes` lie on the wall itself. By `kind`:

| kind | for | its own fields |
| --- | --- | --- |
| `title1` | the heading of a row | `text size color`, `maxW` to keep it narrow |
| none | a sticky note | `text w fill color size bold` |
| `section` | an area; what lies in it moves along with it | `w h name color` |
| `rect` `oval` | a box, a circle | `w h color weight` |
| `line` `arrow` | a line, an arrow | `w h from color weight`; `from` is the corner it starts in: `tl tr bl br` |
| `pen` | drawn by hand | `w h d color weight` |
| `image` `video` | a picture, a video | `src` (`assets/…`) `w h alt` |
| `link` | a link | `href title w h` |

Colours by name: `gray red orange green teal blue purple pink`.

## A board

At its simplest a plain HTML file with inline styles. **People can change by hand only the words and inline styles that stand in the file**; words worked out by a script they cannot. So write out whatever can be written out: every row, every card.

```html
<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>退款要走三步</title>
<style>body{margin:0} .step{border:1px solid #d6d9df;border-radius:10px;padding:16px}</style></head>
<body>
<div style="width:1440px;height:900px;box-sizing:border-box;padding:56px;background:#fff;color:#1a1d24;font:24px/1.5 Inter,'PingFang SC','Noto Sans SC',sans-serif">
  <h1 style="margin:0 0 24px;font-size:46px">退款要走三步，第二步常卡住</h1>
  …
</div>
</body></html>
```

- The outermost box fills the board and is its ground; clicking it is clicking the board.
- Place things with flex or grid and `gap`, so that a longer word pushes its neighbours instead of lying over them. Structures and flows are the exception: their cards stand at fixed places.
- A box with `data-group` was put together by the person: change what is in it, keep the box. A list drawn as scrolled halfway carries `data-scrolled` on its frame, and words outside the frame are then no fault.
- Pictures by relative path, `assets/x.png`. Addresses outside do not open, except Google Fonts.

### Boards that can be clicked through

One `<x-dc>` and one piece of logic in the same file:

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

- `{{ }}` takes names and dots only (`row.name`), no sums; work things out in `renderVals`.
- Inside `<sc-for list as>` there is `$index`. `<sc-if value>`. `<dc-import name="Card" title="…">` puts `Card.dc.html` in place, its attributes arrive as that board's `this.props`.
- Events are `onClick="{{ name }}"`. `componentDidMount`, `componentDidUpdate` and `componentWillUnmount` exist.
- What `data-props` names becomes a control in the side panel: `editor` is `color`, `boolean`, `range` (`min max step unit`), `enum` (`options`) or `text`.
- A link to a board's file name goes to that board while presenting. Without any of this a plain `<script>` works too.

The files are laid out the way Claude's Design canvas lays out its own, so a folder can be used on either side; its design-system components are not here.
