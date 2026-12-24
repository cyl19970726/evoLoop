import { crc32, deflateSync } from "node:zlib";
import { randomInt } from "node:crypto";

// The picture of the "see images" question: three framed words among specks, drawn here so no picture is ever the same twice.

/** Letters and digits that are not taken for one another, five by seven dots, one row per string. */
export const glyphs: Record<string, string> = {
  A: "01110 10001 10001 11111 10001 10001 10001", C: "01111 10000 10000 10000 10000 10000 01111", E: "11111 10000 10000 11110 10000 10000 11111",
  F: "11111 10000 10000 11110 10000 10000 10000", H: "10001 10001 10001 11111 10001 10001 10001", J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001", L: "10000 10000 10000 10000 10000 10000 11111", M: "10001 11011 10101 10101 10001 10001 10001",
  N: "10001 11001 10101 10101 10011 10001 10001", P: "11110 10001 10001 11110 10000 10000 10000", R: "11110 10001 10001 11110 10100 10010 10001",
  T: "11111 00100 00100 00100 00100 00100 00100", X: "10001 01010 00100 00100 00100 01010 10001", Y: "10001 10001 01010 00100 00100 00100 00100",
  "3": "11110 00001 00001 01110 00001 00001 11110", "4": "00010 00110 01010 10010 11111 00010 00010", "7": "11111 00001 00010 00100 01000 01000 01000",
};
const letters = Object.keys(glyphs);
/** A word nobody can guess; every letter of it can be drawn. */
export const randomWord = (length = 6): string => Array.from({ length }, () => letters[randomInt(letters.length)]!).join("");

const WIDTH = 640, HEIGHT = 460;
type Colour = readonly [number, number, number];
export const frameColours = { red: [214, 40, 40], blue: [36, 84, 200], green: [30, 140, 70] } as const satisfies Record<string, Colour>;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const size = Buffer.alloc(4), sum = Buffer.alloc(4);
  size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
}

/** A PNG with one word in each coloured frame, top to bottom in the order given. */
export function framedWords(words: ReadonlyArray<{ colour: Colour; word: string }>): Buffer {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 3, 255);
  const fill = (x: number, y: number, w: number, h: number, colour: Colour) => {
    for (let row = Math.max(0, y); row < Math.min(HEIGHT, y + h); row++) for (let column = Math.max(0, x); column < Math.min(WIDTH, x + w); column++)
      pixels.set(colour, (row * WIDTH + column) * 3);
  };
  words.forEach(({ colour, word }, index) => {
    const dot = 9, width = word.length * 6 * dot + 40, height = 7 * dot + 44, left = 20 + randomInt(WIDTH - width - 40), top = 20 + index * 145;
    fill(left, top, width, height, colour);
    fill(left + 7, top + 7, width - 14, height - 14, [255, 255, 255]);
    [...word].forEach((letter, position) => glyphs[letter]!.split(" ").forEach((row, y) => [...row].forEach((on, x) => {
      if (on === "1") fill(left + 24 + (position * 6 + x) * dot, top + 22 + y * dot, dot, dot, [40, 40, 48]);
    })));
  });
  for (let speck = 0; speck < 1500; speck++) fill(randomInt(WIDTH), randomInt(HEIGHT), 2, 2, [150 + randomInt(80), 150 + randomInt(80), 150 + randomInt(80)]);
  const rows = Buffer.alloc(HEIGHT * (WIDTH * 3 + 1));
  for (let row = 0; row < HEIGHT; row++) pixels.copy(rows, row * (WIDTH * 3 + 1) + 1, row * WIDTH * 3, (row + 1) * WIDTH * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(WIDTH, 0); head.writeUInt32BE(HEIGHT, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
