---
name: canvas
description: 一面能拖、能放大、能圈着说话的墙，每块画板是一个 HTML 文件。要把一件事讲清楚、画界面原型、并排几个方案、画流程和结构图，或使用者说“画出来”“出个图”“用画布”“图文并茂”时用它。人在墙上改的字、挪的位置、说的话，都会回到你手里。任何智能体都能用，在浏览器里打开，不要登录。 A wall of boards for explaining, comparing, prototyping and drawing flows or structures.
---

# Canvas

A canvas is a folder: `canvas.json` says where each board is, and each board is one HTML file. You write files, the person looks at them in a browser. Either of you can change things at any time, and the changes come together.

**Write to the person, on the boards and in answers, in the person's own language.** This page is in English for you; the program answers in Chinese.

```bash
C=<the folder of this SKILL.md>/bin/canvas.mjs   # needs Node 24; pictures and the check also need Chrome
D=<the canvas folder>                            # anywhere; if `new` says it will go along into git and you do not want that, put it where git does not look
node $C new $D --title "what this canvas is about"
node $C add $D Main.dc.html --title "its name in two or three words" --w 1440 --h 900
node $C open $D                                  # prints an address, http://127.0.0.1:…, for the person
```

## One round

1. **Know what the person should understand.** List the boards, one sentence of finding for each. Copy out the figures that matter and the decisions the person has to make, line by line, and check the finished drawing against that list. If something that would change the result is open and the person is there, ask one question made from their material; otherwise decide, and say in one line what you assumed.
2. **Read before you draw**, all that apply:
   - [mechanism.md](references/mechanism.md): FIRST when the question is what the architecture is, how something works, which layers it needs or whether it is sound. It finds what is worth drawing; without it one gets screens and general remarks.
   - [drawing.md](references/drawing.md): how a thing is made clear. Always.
   - [looks.md](references/looks.md): how it is made to look good. Always. **Before the first board, write down what each colour stands for, what all boards share, and what each thing looks like.** The colours come from the subject, not from the samples.
   - [diagrams.md](references/diagrams.md): for structures, layers and flows: how they are laid out. Without it these come out as a page of small boxes.
   - [format.md](references/format.md): how the files are written. Before your first board, and for anything people can click.
3. **Open it, then fill it.** `add` the boards with their titles and places, `open`, then write. **The first board is finished before the second is begun**: draw it, look at its picture, change it until it is good, for it settles the colours, the letters and the parts of all the others. Then two or three at a time, each looked at before the next. The person can watch it grow.
4. **Write files.** Write and change the `.dc.html` files directly; the open page follows by itself. The person may be changing the same board: both changes are kept, so go on writing files as you do, each in one go. Only what a program writes into a file it has held open for more than ten minutes may go unseen. To put a board into an area or behind another one, `add` and `move` take `--in AREA` and `--after BOARD`; `list` shows areas and boards, and in which boards a word stands.
5. **Check it before you say it is done.**
   - `check` finds words cut off, overlapping, running over the edge of their card or close to it, too small or too pale, columns that miss each other by a little, empty places left in, lines and words that are covered, and boards of nothing but boxes and words. Work until nothing is marked “必须改”. Where it says “整个看不见”, it is right if you cannot find the thing in the picture: look which one it means.
   - `shot --wall` and `shot BOARD`: **open the pictures with your image tool and look**, then say in your own words what you see. A picture you did not open is not a check. After a change, take it anew.
   - Let somebody read it who knows nothing of it: with only titles and pictures, can they say what each board tells?
6. **Keep a version**: `keep D "what changed"`. The person can look at two side by side with the changes ringed. `diff` tells which words and places changed, `shot --version N` shows how it was, `restore` goes back. Boards nobody needs go with `remove`; their words stay in the versions.
7. **Listen, and answer in place.** See below.

## When the person has spoken

- `said` gives what the person said by pointing at the wall, `wait` waits for the next thing. Each is given once. If nobody speaks in time, the exit code is 3.
- They may also draw a ring round a part of a board, or round several boards. Then `said` lists what lies in it. Look before you change anything: `shot --said N` is a picture of that place with the ring as they drew it. What they say holds for all of it, not for the first thing on the list.
- "This one", "here": run `view` first. It tells which board they are looking at and what they have selected.
- "Board 67" is the number at the start of a title (“67 · …”); where titles have none, the number written on the wall. The commands take the same.
- If a change takes a while, answer first and then change. Do not leave them waiting.
- **What they speak of is all you change.** Everything else keeps its words, places, sizes and colours. If you think more should change, say so, and leave it. Afterwards `answer D N "what changed" --done`, naming every board you touched.
- "That is fine" gets one line in return, and no `stop`: they may still be looking.

## Showing it

- Give the person the address `open` prints. If you have a browser panel, open it there; if not, add `--show`, and it opens in their own browser.
- What they save with “存出去” lies in `.canvas/out/` of the canvas folder; an ordinary browser downloads it as well.
- The service ends by itself 8 hours after the last page is gone; `open` gives the same address again. `stop` waits until the page is closed, `stop --now` does not.

## After the person has changed something

People change words, move things and take things away. **Read the file again before you change a board**, and work on it as it is now; never write your remembered version over it. Where they are writing at this moment, what they write stands, so read once more after your change and see whether yours is there.

A script that made a drawing is not run again once a person has touched it: it writes the old state. From then on change the board's file itself.

The commands tell you once what a person has changed. If you write over their words with an old version, the program puts theirs back and tells you. If you do mean to change them, write it a second time and it counts.

## Passing it on

They have this program too and will change it: `export D --format zip --out away.zip`; they unpack it and `open`. When theirs comes back, **do not put it over yours**. `merge D back.zip --by NAME` keeps what both changed. Where both changed one place, yours stays, theirs is kept as a version, and it is listed: ask the person. Boards that cannot be read are left alone on both sides and listed too; pictures that were replaced lie in `.canvas/replaced/`. What was said does not go along unless you add `--words`.

They do not have it: `export D --format folder --out NEW_FOLDER`. Its `index.html` is one page of pictures from top to bottom that anybody can open, and `canvas/` is the canvas itself. For pictures alone, `--format png` or `pdf`.

## Only on this machine

The service listens on `127.0.0.1` only. Boards run in closed frames: they reach no other page and nothing outside this machine, except Google Fonts. No keys or passwords in a canvas. What will be public shows made-up data, no real names and no real orders.
