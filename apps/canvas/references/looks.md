# Making it look good

People have made up their mind about a board before they read a word of it. What goes wrong is nearly always the same page: a title, small grey words below it, then equal boxes in faint colours. Making it good takes no more words and no more parts, only one strong colour, one picture, and letters of very different sizes.

## Choose one look before you draw

**One look for the whole wall, one you can name.** If the subject has colours of its own, those come first: a company's brand, an app that exists (take the exact values from its source, not from memory), a ticket, a map. Otherwise take one of these five and say in a line which one it is.

| Look | For | Ground | Letters | Main colour, large | Accent | Quiet |
| --- | --- | --- | --- | --- | --- | --- |
| Map [map](looks/map.dc.html) | who does what, how one thing goes. Read [diagrams.md](diagrams.md) first | `#f3f5f9`, rows `#fbfcfe` | `#141a24` | by kind: people `#eceff4`, work `#dcf3e8`, system `#fdeadb`, checks `#e1ebfb`, records `#ece7fb` | `#c02645`, for the one missing thing only | edges `#c6cedb`, lines `#5b6980` |
| Plan [plan](looks/plan.dc.html) | layers, what is missing. Read [diagrams.md](diagrams.md) first | `#f7f7f2` | `#16211d` | `#0e4a3c` | `#c8461a`, half done `#fbe3d3` | `#e3eae4` |
| Blue and yellow [paper](looks/paper.dc.html) | choosing, before and after | `#ffffff` | `#12151c` | `#0b3b8c` | `#ffd23f` | `#f1f4f9` |
| Night [night](looks/night.dc.html) | progress, where it is stuck | `#0d1016` | `#eef1f6` | `#171b24`, edge `#2c3341` | `#ff8a7a` | good `#5cc794`, under way `#7ea8ff` |
| Ledger [ledger](looks/ledger.dc.html) | figures, change over time | `#fde9d9` | `#2a1512` | `#7a1f3d` | the main colour is the accent | `#d9a78c`, lines `#e3c3ae` |

A wall often holds more than one kind of board: a flow, then a choice. Take the colours and letters of one look for all of it, and only the arrangement from the sample that fits each board.

[looks/all.png](looks/all.png) shows the five side by side. Open it with your image tool, pick one, then read the source of that one sample. Take letter sizes, distances and line weights from it. Lay the content out the way your subject wants.

Typeface: `Inter,'PingFang SC','Noto Sans SC',sans-serif`. Ledger titles: `'Songti SC','Noto Serif SC',serif` at weight 900.

## Every board

1. **One picture, a third to a half of the board.** Decide what it is before you write a word. It is the thing itself: 86 guests are 86 small people. Teapots, leaves and borders are ornament, not a picture; one on a whole wall at most. Boxes with words in them are not a picture either, except in a structure, where the grid, the lines and the marks are the picture.
2. **The main colour covers a large field and runs to the edge.** Pale fills and grey lines look like an empty sheet from afar. (In Map, the field is the one band that says what to remember.)
3. **The accent has one meaning**, the one in the title. Usually that is one place. Five things that really are alike may all carry it, but then nothing else does.
4. **Letters differ a lot in size.** Title 32 to 50px, the figure that matters 58 to 92, headings 20 to 30, names on cards and text 17 to 19, labels 15. Five sizes on a wall at most. The largest letters are what a person should remember, with what it is written right beside them. If there is no such figure, the title is the largest: do not make one up.
5. **Heavy on one side, light on the other.** 40 to 60 or 30 to 70, not equal boxes in a row. Columns start and end on the same lines. If half the board is empty, enlarge the picture.
6. **Leave room.** 56px or more inside the edge, 40px or more between groups. Crowding spoils good colours sooner than anything else.
7. **The ground speaks too.** A figure on a coloured field is taken to belong to that field. If it does not, move it off, rather than explain it in small print.

## What a thing looks like

| It is | Draw |
| --- | --- |
| how many | one cell or figure for each, so that one can count them |
| more and less, before and after | bars side by side, lengths in true proportion |
| shares of a whole | one stacked bar |
| what comes after what, and how much gets through | one line whose thickness follows the amount |
| time | one axis; the length of a bar is the time really taken; waiting is drawn empty, with who waits for whom; a dashed upright line at the moment that matters |
| what is inside what | nested boxes, pale outside, white inside |
| a screen, a conversation, a letter | a small one of it: phone, bubble, envelope |
| done, stuck, not begun | a tick, a solid change of colour, an empty box, each with a word beside it |
| two options | only what differs between them, drawn alike and placed so that one can point at the difference |

A few rectangles and lines in inline SVG are enough. Write the words onto the thing, not into a key. The same thing looks the same all over the wall.

## Details

- Corners all square, or all with one radius. Two line weights. No shadows.
- Letters need a contrast of 4.5 to 1 against what is behind them, 3 to 1 from 24px. What colours tell apart must also differ in lightness; blue and orange rather than red and green. Where you want to write small and in grey, the line can mostly go; column headings and labels that stay are as dark as the text.
- One sentence stands once, not in a dozen cells; a cell holds only its mark. The same ornament in the same corner of every board looks like a template.
- Leave out: gradients, emoji, a coloured bar down the left of a card, a random colour for each box, one coloured word in a title, `01 / 02 / 03`, small capitals above a heading.

## Look at the picture

Take it anew with `shot` after the last change, and look at it at a third of its size.

1. What do you see first? Is it what the title says?
2. Cover the words: can you still tell what it is about?
3. Does it belong with its neighbours?

Then read the material once more: which figure that matters, which decision, is not there?
