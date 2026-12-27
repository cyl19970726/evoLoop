# Systems: find the mechanism first

Read this first when somebody asks what the architecture of a thing is, how it works, what layers it needs, or whether it is sound. Such walls fail in one way above all: they draw what stands around the subject. Screens of the product, a list of what exists, what each term means. All of it may be right, and the reader still cannot say how the thing works.

## Before any board: ten questions

Read the thing itself, the source and the records of real runs, not only what was written about it. Write one or two lines under each question, and where you found it. A question you cannot answer sends you back to the source, not to the drawing.

1. **What is kept, and which of it has the last word?** For each store: if it were deleted, could it be made again from something else? What can be made again is never the truth, however large it is drawn elsewhere.
2. **What does each part do that no other part does?** Finish the sentence "without it, …". If you cannot, it is not a layer. It is a step, a tool or a name.
3. **When is the work done?** When something comes in, when somebody asks, or at a set time. Two designs with the same parts often differ in this alone.
4. **Where do two parts touch?** At each such place: what is handed over, and what does a mistake there cost? Is it gone with this one answer, or does it stay?
5. **Who proposes, who decides?** At which steps does a model or a person suggest something, and which step lets it in, by which rule?
6. **What happens when something turns out wrong?** Follow one mistake to its end. How much stops working with it, and who brings it back?
7. **How far is each part in truth?** In use, built but never used, written but not merged, half, not there. From the code or from a run, never from a plan. Look through the open pull requests and issues before you write "not there".
8. **Who notices?** For each thing the system reacts to, a change, a mistake, a date that has passed: does it look by itself, or does somebody have to tell it? A reaction that works well and that nobody sets off is the hole most easily overlooked.
9. **What does use leave behind?** After it has been used once, is anything in it better or different the next time? Follow that way back to the start and see where it breaks off.
10. **What would the reader guess wrong?** These answers are the findings, and the findings are the titles.

## Choose the boards

A board belongs to the core when all three hold:

- It answers a how, a why or a what-if about the subject itself.
- **Its title could be false.** Put the name of another product into it: if it is still true, it says nothing. "The locker is easy to use" goes; "a parcel nobody fetches blocks a box for good, for nothing ever empties it" stays.
- After reading it somebody would build or decide something differently.

A figure on a board has to prove its title. Where the title sets one case against another, the figure gives each of them by itself, with its own total. Say the title is "A reminder would empty a box only when the owner has forgotten the parcel". "It would have emptied 19 of the 60 blocked boxes" does not prove that; "19 of the 35 whose owner had forgotten, none of the 25 whose owner had moved away" does.

Screens, lists of features, definitions and history are not core. They come after the core has been agreed on, or not at all.

The usual ones, in this order. Leave out those that have nothing to say about your subject; six to nine are enough.

| Board | Its question | How it is laid out |
| --- | --- | --- |
| The whole | Which layers, what is each alone responsible for, how does work run through them | a row for each layer; the way in and the way out as two lines across the rows |
| The idea | What is the one thing to have understood | the same case, treated in two ways, one under the other, with only the difference in colour |
| The joints | Where do the parts touch, and what does a mistake cost there | a row for each joint, the same columns in all |
| The way in | How does one thing get from arrival to being kept | steps from left to right, a row for each of those who act: program, model, person, gate |
| The smallest thing kept | What is it made of, what does each part of it rest on | one large, with lines to its parts |
| When it is wrong | What stops, what is told, what comes back | one mistake, followed from left to right |
| Coming back | What does use leave behind, and how does it get in again | a ring: the same thing before and after one round, with what has been added |
| In use | How does the real work use all this, step by step | the work itself, large; the layer used at each step as a small mark |
| One layer, opened | What is it made of inside, and what is done to it | see below |
| The verdict | What is right, half done, missing; what comes first and why | a row for each layer, in the order of the first board |

One case runs through all of them, with the same names and figures. The names of parts are the same on every board, and so is the order of the layers. One word never stands for two things: if the rules for writing a page and the rules an agent works by are both called "rules", readers take them for one.

## Layers

- A layer rests on the one below. For each say three things in a few words: what it alone does, what goes wrong without it, whether it has the last word or can be made again. A row that has only a name and a list of its parts tells nothing.
- **What acts on several layers is not a layer.** A gate, a check that runs at night: they stand upright at the side, across the rows they act on.
- The ways through are lines across the rows, one for in and one for out, with numbers at the steps, so that a reader can walk along with a finger. Where one of them does not arrive today, it breaks off there.
- Tell by shape who acts: a store, a program, a model that proposes, a rule that decides. The rule that decides is the one heavy shape.

## One layer, opened

When the reader names a part of the whole, or the subject hangs on one, open that part and ask the same of it: which layers does it have itself, what does each alone do, who writes it? Say on the board which layer of the first board is being looked at. Without that, five layers here and three there read as a contradiction.

- **What is done to it** goes into a grid: a row for each operation, a column for each layer inside, and in each cell whether it is read or written. An empty cell and a missing row are findings: a layer that nothing ever writes can never improve.
- **Follow the rules to whoever does the work.** Rules that stand in a file or in the source are not yet rules that the model was given. Look at what is really handed over at that step, and draw that beside what there is.
- **Each cell is a claim of its own.** Look up every one in the source. The cells filled in because the pattern suggested it are the ones that turn out wrong.
- For anything that checks, write three lists: what it finds, what it reports wrongly, what it cannot see.

## A model in the reader's head

It is good when the reader can **predict** with it. Try it: ask something the board does not say, "what happens if the source is withdrawn?", "what if two of the five copied from each other?". If the picture gives the answer, it is a model. If one has to ask back, it is a list.

So the board shows the thing at work on one case, and what changes, not the names of its virtues.

## Two tests at the end

**Readers who know nothing.** Write what-if questions with their answers, five or more, taken from the ten above, before the drawing is begun, and keep them from whoever draws. When it is done, give two readers the pictures and the questions, nothing else. One wrong in five: change the drawing, not the questions.

Ask them also what they would still like to know and where two boards say different things. That is worth more than the marks. What they ask and no board answers is often a part of the mechanism that you left out: look it up in the source, and draw it.

**Somebody who knows it well.** Give the page of facts, not the pictures, to whoever looks after the thing, and ask for a short list: which sentence is wrong, what it should be, in which file and line. Check that list against the source too before you take it over. What was read in the code but never run is marked so on the board.
