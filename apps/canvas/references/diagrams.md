# Structures and flows

Read this first whenever a board shows who is connected to whom, what the layers are, or how one thing goes from start to end. What such boards should say in the first place is found with [mechanism.md](mechanism.md). These are the boards that most often come out as a page of small boxes. What saves them is a grid settled in advance, one job for colour, and a drawing of each thing beside its name.

## Pick the sample by the question

| The title asks | Start from | Colour tells | How far a thing has come |
| --- | --- | --- | --- |
| Who does what, what is handed over, at which step it sticks | [looks/map.dc.html](looks/map.dc.html): a row for each party, a column for each step | which party or kind it is | a small dot, always in one dark colour: filled = in use, ring = built but not used yet, dashed ring = not there |
| What the layers are, what each has, what is missing | [looks/plan.dc.html](looks/plan.dc.html): a row for each layer | how far it has come | the colour itself, plus two or three words in the card: solid = to add, pale = half done, white = there, dashed = later |

Read the source of the one you picked for how it is arranged: the rows, the columns, the way the lines run. Lay your own content out anew, in the colours and letter sizes of your own wall.

**Colour has one job on a wall.** Kind and progress both in colour, and neither can be read: whichever of the two colour does not tell is told by shape, in one dark colour.

Several tints of equal strength read as one grey from afar. They are allowed for one thing only: to tell kinds apart in a map, where a row or a word says the same and nothing is lost if they blur. Even there, the one place the title or the band speaks of is a solid, dark fill, and that colour stands nowhere else, not for a kind and not for a mark.

## Settle the grid before you write

1. Make four lists: the parties or layers; the steps; what is handed over at each step; how far each thing has come.
2. One row for each party or layer, one column for each step. What belongs to one step stands in one column, so that reading down tells who does it, which rule holds and where it is written. A step nobody does yet gets a row of its own named “nobody”, at the column where it is missing; laid across two rows it looks like the job of both. What leads from one layer up to the next is not a layer: leave it without a band and say what it does on its line, or people count one layer too many.
3. Write down `left`, `top`, `width` and `height` of every card before the first line of markup. Whole pixels. One size for each kind of card. The middles of a row lie on one level line, the middles of a column on one upright line.
4. Gaps: 32px or more between cards, 40px or more between rows. Where words sit in a gap, the width of the words plus 16.
5. If it does not fit, use the height too, never smaller letters: what has too many steps for one row goes on in a second one that runs back, and is a loop one can follow. More than that is two boards: the whole, and one part of it enlarged.

## Cards

- A small drawing of what happens there, then a bold name of two to six characters (two or three words in English), 26 to 30px, then at most one short line of 20 to 22px. More means the card is two things, or belongs in a row of rules. What is missing at a step sits on that step's own card, in the colour of what is wrong.
- Boxes inside boxes: two levels at most. The outer one says what it is in its left column; its cards stand to the right of that.
- What can be counted is drawn, one cell for each: 6 of 12 in use is twelve small cells, six filled. Where a number falls from step to step, write the difference between them and mark the largest one.
- The key is one line at the right of the title and lists only marks that occur.

## Lines

- **Every line is its own `<svg>`**, so that a person can pick it, move it or take it away. Give it the box round its line plus 8px on each side, and write the same four numbers into `viewBox`. The path then keeps the coordinates of the board and there is nothing to convert:

```html
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" fill="#5b6980"/></marker></defs></svg>

<!-- From a card at left 240, top 288, 156 x 96 to the next one at left 428: from (396, 336) to (426, 336) -->
<svg role="img" aria-label="登记以后去查" viewBox="388 328 46 16" style="position:absolute;left:388px;top:328px;width:46px;height:16px"><path d="M396 336H426" fill="none" stroke="#5b6980" stroke-width="2" marker-end="url(#head)"/></svg>
```

- It leaves the middle of one edge and stops 2px before the middle of the other. Right edge: (`left + width`, `top + height/2`). Bottom edge: (`left + width/2`, `top + height`). There and back are two lines, a third in from each side.
- **A line says what is handed over**: "the price", "the repaired computer". Not "related to". The words sit in a small rounded label on the line, or 10px beside it. Cards in one row, read left to right, need no words between them.
- Every card in a flow has a line in or out. One with none is a question to the reader: what is it for? Join it, or leave it out.
- Only level and upright, all bends with the same corner (12px). A line that goes back runs round the outside, or through the free strip between two rows, never through a card or through words. Two that go back get a height each.
- Order in the file is order on the board: rows first, then lines, then cards, then the labels on lines. A row written after a line hides it.
- Lines do not follow cards. Whoever moves a card works out again every line that touches it.

## The one thing to remember

What the title says stands once on the board at a size nothing else has: the missing step, the gate where it sticks. A full-width band, or a card two rows high. If the question is "which one first" and the material does not say, draw the candidates alike, say which figure would settle it, and leave the choice to the person. Do not make up a reason, and do not fill the place with a count such as "5 to add". Put the candidates side by side in one band at the foot of the board that asks, each with what it brings in a few words. One decision, one band: do not ask the same thing on two boards. This band is quiet, a pale ground with thin-edged cards, each with a small piece of the mark it has in the picture: the strong colour was spent above, and a second heavy field pulls the eye away from there. Only a band that states the finding itself, as in the map sample, is heavy, and then nothing else is.

## Look at the picture

1. At a third of its size: can you count the rows and columns? Is the first thing you see what the title says?
2. Put a finger on any line: can you say who hands what to whom?
3. In greys: can you still tell how far each thing has come?
4. Is there a colour nobody needs? Take it out.
5. Count: does every number in a title agree with what is drawn, on this board and on the others?
