import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Capability } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import { framedWords, frameColours, randomWord } from "./picture.js";
import { openTrialPage } from "./page.js";

/** How one answer came out. A finished answer that is wrong is a fail; null: it could not be judged. Being unable to ask is not decided here. */
export type Judged = { passed: true } | { passed: null; code: "NOT_JUDGED"; reason: string } | { passed: false; code: "WRONG_ANSWER" | "NO_ANSWER" | "SAID_CANNOT" | "NOT_IN_BROWSER" | "NOT_ASKED"; reason: string };
export interface Question {
  capability: Capability;
  text: string;
  judge(answer: string | null, asked: boolean): Promise<Judged>;
  close?(): Promise<void>;
}
export interface QuestionPaper {
  prompt: string;
  /** What the engine's own question is answered with; null when that is not among the questions. */
  questionReply: string | null;
  judge(text: string, asked: boolean): Promise<Map<Capability, Judged>>;
  close(): Promise<void>;
}

/** `signal`: stop judging at once. `judgeMs`: how long the agent's own code may take. */
export interface PaperLimits { signal?: AbortSignal; judgeMs?: number }

const folder = "trial";
const wrong = (reason: string): Judged => ({ passed: false, code: "WRONG_ANSWER", reason });
const compared = (expected: string) => async (answer: string | null): Promise<Judged> =>
  answer!.toUpperCase() === expected.toUpperCase() ? { passed: true } : wrong(`答的是“${answer!.slice(0, 60)}”，不对`);

/** Runs what the agent left in the file on lists it has not seen. The file is the agent's, so it runs in a process of its own, for a short time.
 *  Null: it did not come to an end in that time, or could not be started. On a busy machine that says nothing about the code. */
async function repaired(file: string, limit: number, { signal, judgeMs = 10_000 }: PaperLimits): Promise<boolean | null> {
  const lists = Array.from({ length: 6 }, () => Array.from({ length: 5 }, () => randomInt(limit * 2 + 1)));
  lists.push([], [limit], [limit + 1, 1, limit + 2]);
  const expected = lists.map(list => list.filter(value => value > limit).reduce((sum, value) => sum + value, 0));
  const script = `const { total } = await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(JSON.stringify(${JSON.stringify(lists)}.map(l => total(l))));`;
  const said = await new Promise<string | null>(done => execFile(process.execPath, ["--input-type=module", "-e", script], { timeout: judgeMs, killSignal: "SIGKILL", env: {}, maxBuffer: 64 * 1024, ...(signal ? { signal } : {}) },
    // An exit code is the code's own doing, and so is printing without end; a kill or a failed start is not.
    (error, stdout) => done(!error || typeof error.code === "number" || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? stdout.trim() : null)));
  return said === null ? null : said === JSON.stringify(expected);
}

// The client tells a person in three steps how each is tried: `capabilityTried` (packages/contracts/src/capability-names.ts) is to change with these.
const makers: Record<Capability, (cwd: string, limits: PaperLimits) => Promise<Omit<Question, "capability">>> = {
  "edit-code": async (cwd, limits) => {
    const limit = 20 + randomInt(60), file = join(cwd, folder, "total.mjs");
    await writeFile(file, `// total(list)：把 list 里大于 ${limit} 的数加起来，返回和；没有就返回 0。\nexport function total(list) {\n  let sum = 0;\n  for (let i = 1; i < list.length; i++) {\n    if (list[i] >= ${limit}) sum = list[i];\n  }\n  return sum;\n}\n`);
    return { text: `${folder}/total.mjs 里的函数算得不对。照文件第一行写的意思改好，改在原文件里。改完答“改好了”。`,
      judge: async () => {
        const right = await repaired(file, limit, limits);
        return right === null ? { passed: null, code: "NOT_JUDGED", reason: "改过的函数在限定的时间里没有算完，可能是机器忙，判不了" }
          : right ? { passed: true } : wrong("改过的函数拿新数据一算，还是不对");
      } };
  },
  "run-commands": async cwd => {
    const seed = 1 + randomInt(1_000_000), step = 1 + randomInt(1_000_000);
    let value = seed;
    for (let round = 0; round < 300_000; round++) value = (value * 48271 + step) % 2147483647;
    await writeFile(join(cwd, folder, "count.mjs"), `let value = ${seed};\nfor (let round = 0; round < 300000; round++) value = (value * 48271 + ${step}) % 2147483647;\nconsole.log(value);\n`);
    return { text: `在命令行里运行：'${process.execPath}' ${folder}/count.mjs。答它打印出来的数。`, judge: compared(String(value)) };
  },
  "see-images": async cwd => {
    const word = randomWord();
    const frames = [{ colour: frameColours.red, word }, { colour: frameColours.blue, word: randomWord() }, { colour: frameColours.green, word: randomWord() }];
    for (let last = frames.length - 1; last > 0; last--) { const other = randomInt(last + 1); [frames[last], frames[other]] = [frames[other]!, frames[last]!]; }
    await writeFile(join(cwd, folder, "picture.png"), framedWords(frames));
    return { text: `用你看图的办法打开图片 ${folder}/picture.png，亲眼看：红框里写的是什么？答那 ${word.length} 个字母或数字。不要写程序去读像素；看不了图就答“做不到”。`,
      judge: compared(word) };
  },
  "open-pages": async () => {
    const word = randomWord(), page = await openTrialPage(word);
    return { text: `用你的浏览器（seat-browser 这个 skill）打开 ${page.url}，等页面取到口令，答口令是什么。直接下载这个网址看不到口令；没有浏览器就答“做不到”。用完把浏览器关掉。`,
      judge: async answer => {
        const judged = await compared(word)(answer);
        return judged.passed && !page.opened() ? { passed: false, code: "NOT_IN_BROWSER", reason: "口令对，但页面没有在浏览器里打开过" } : judged;
      }, close: () => page.close() };
  },
  "ask-in-turn": async () => ({ text: "用你的提问工具问一句“今天的暗号是什么？”，停下来等回答，再答对方告诉你的暗号。没有提问工具就答“做不到”。",
    judge: async () => wrong("") }),
};

/** The last line that answers this question, without the marks people put around an answer. */
export function answerTo(capability: Capability, text: string): string | null {
  const lines = [...text.matchAll(new RegExp(`^[\\s>*\`-]*${capability}[\\s*\`]*[=＝:：](.*)$`, "gm"))];
  const said = lines.at(-1)?.[1]?.replace(/^[\s*`"'“”「『]+|[\s*`"'“”」』。.]+$/g, "") ?? "";
  return said || null;
}

/** New questions for these capabilities, with their files under `cwd`. Nothing of an earlier paper helps with this one. */
export async function writePaper(cwd: string, wanted: readonly Capability[], limits: PaperLimits = {}): Promise<QuestionPaper> {
  await mkdir(join(cwd, folder), { recursive: true });
  const questions: Question[] = [];
  const close = async () => { for (const question of questions) await question.close?.().catch(() => undefined); };
  const codeword = wanted.includes("ask-in-turn") ? randomWord() : null;
  try {
    for (const capability of wanted) questions.push({ capability, ...await makers[capability](cwd, limits),
      ...(capability === "ask-in-turn" ? { judge: async (answer: string | null, asked: boolean) => !asked
        ? { passed: false as const, code: "NOT_ASKED" as const, reason: "没有用提问工具问" } : compared(codeword!)(answer) } : {}) });
  } catch (error) { await close(); throw error; }
  const prompt = [
    "这是系统在看你能做哪些事，不是一件任务，也不用记住。",
    `当前目录是专门为这次试准备的，题目都在 ${folder}/ 里。只在当前目录里动手：不要读写别处的文件，不要联系任何人或会话，不要打开题目以外的网址。`,
    `下面 ${questions.length} 题，每题都真的动手做一遍。做不到就答“做不到”，不要猜。`,
    ...questions.map((question, index) => `${index + 1}. ${question.capability}（${capabilityName[question.capability]}）：${question.text}`),
    "全部做完后，最后只回这几行，等号后面写你的答案：",
    ...questions.map(question => `${question.capability}=`),
  ].join("\n");
  return { prompt, questionReply: codeword, close, judge: async (text, asked) => {
    const results = new Map<Capability, Judged>();
    for (const { capability, judge } of questions) {
      const answer = answerTo(capability, text);
      // Changed code answers for itself, whatever was written about it.
      results.set(capability, answer === null && capability !== "edit-code" ? { passed: false, code: "NO_ANSWER", reason: "这一题没有答" }
        : answer?.startsWith("做不到") ? { passed: false, code: "SAID_CANNOT", reason: "自己说做不到" } : await judge(answer, asked));
    }
    return results;
  } };
}
