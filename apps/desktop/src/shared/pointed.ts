/**
 * One place in a session's working directory, preview or terminal, one sentence of the conversation, or words of a document, that the person points at
 * while saying something. The service's message has no
 * field for it: it goes at the head of the words, in lines the agent reads as they are and the chat reads back into a small card. `readPointed`
 * takes only what `writePointed` would write, to the letter; anything else stays the plain words it is, so nothing a person typed is ever lost.
 */
export interface Pointed {
  /** `said`: a sentence of the conversation, or part of one; `where` is when it was said, if known. `doc`: a document, or words marked in it; `where` is which one and which revision. `goal`: what stands written of a goal; `where` is which one. */
  kind: "preview" | "changes" | "terminal" | "file" | "said" | "doc" | "goal";
  /** Said on the box and on the message, 60 characters at most: “LoginPage.tsx，第 18–20 行”. */
  label: string;
  /** Exactly where, for the agent: file and lines and which side of a change; address, width and element; which terminal and command. */
  where: string[];
  /** The words selected, as they are there; 4000 characters at most, and it says when it was cut. */
  quote: string;
}

export const pointedKinds: Record<Pointed["kind"], string> = { preview: "预览", changes: "改动", terminal: "终端", file: "文件", said: "对话", doc: "文档", goal: "目标" };
export const pointedLimits = { label: 60, quote: 4000 };
const cut = "\n…（后面的没有带上）";
const top = /^【指着·(预览|改动|终端|文件|对话|文档|目标)】([^\n]*)$/;
const where = "位置：", quoted = "> ", end = "【指着的到此】";
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");
const short = (text: string) => text.length > pointedLimits.label ? `${text.slice(0, pointedLimits.label - 1)}…` : text;

const elementNames: Record<string, string> = { button: "按钮", img: "图片", input: "输入框", textarea: "输入框", select: "输入框", a: "链接" };
const nameLimit = 20;

/**
 * What a card and the frame on the picture call the place. An element of the preview is called by the words on it, or by what it is. The message
 * keeps its own label and selector: the agent finds the code by them.
 */
export function shownName(pointed: Pointed): string {
  if (pointed.kind !== "preview") return pointed.label;
  const words = Array.from(pointed.quote.replace(/\s+/g, " ").trim());
  if (words.length) return words.length > nameLimit ? `${words.slice(0, nameLimit - 1).join("")}…` : words.join("");
  return elementNames[/^[a-z0-9-]*/i.exec(pointed.label)![0]] ?? "这一块";
}

/** The same place, within what a message takes. */
export function fitted(pointed: Pointed): Pointed {
  const { quote } = pointed;
  return { kind: pointed.kind, label: short(oneLine(pointed.label)), where: pointed.where.map(oneLine),
    quote: quote.length > pointedLimits.quote ? `${quote.slice(0, pointedLimits.quote - cut.length)}${cut}` : quote };
}

export function writePointed(pointed: Pointed, words: string): string {
  const at = fitted(pointed);
  return [`【指着·${pointedKinds[at.kind]}】${at.label}`, ...at.where.map(line => where + line), ...at.quote ? at.quote.split("\n").map(line => quoted + line) : [], end,
    ...words ? [words] : []].join("\n");
}

export function readPointed(content: string): { pointed: Pointed; words: string } | null {
  const lines = content.split("\n"), first = top.exec(lines[0]!);
  if (!first) return null;
  let next = 1;
  const places: string[] = [], quote: string[] = [];
  while (lines[next]?.startsWith(where)) places.push(lines[next++]!.slice(where.length));
  while (lines[next]?.startsWith(quoted)) quote.push(lines[next++]!.slice(quoted.length));
  if (lines[next] !== end) return null;
  const kind = (Object.keys(pointedKinds) as Array<Pointed["kind"]>).find(key => pointedKinds[key] === first[1])!;
  const pointed = { kind, label: first[2]!, where: places, quote: quote.join("\n") }, words = lines.slice(next + 1).join("\n");
  return writePointed(pointed, words) === content ? { pointed, words } : null;
}
