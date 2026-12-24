/** A command's output as words: what a terminal would have been left with, without its colours. */

// eslint-disable-next-line no-control-regex
const controls = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]|[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f]/g;
// eslint-disable-next-line no-control-regex
const moves = /(\r|\u001b\[[02]?K)/, toStart = /\u001b\[1?G/g;

/** One line as written over itself: a return starts again at the left, over what is there; an erase takes away the rest, or all of it. */
function written(line: string): string {
  let shown = "", at = 0;
  for (const piece of line.split(moves)) {
    if (piece === "\r") at = 0;
    else if (piece === "\u001b[2K") shown = "";
    else if (piece === "\u001b[K" || piece === "\u001b[0K") shown = shown.slice(0, at);
    else {
      const words = piece.replace(controls, "");
      if (!words) continue;
      shown = shown.slice(0, at).padEnd(at) + words + shown.slice(at + words.length);
      at += words.length;
    }
  }
  return shown;
}

export const plain = (output: string): string[] => output.replace(toStart, "\r").replace(/\r+\n/g, "\n").replace(/\n$/, "").split("\n").map(written);
