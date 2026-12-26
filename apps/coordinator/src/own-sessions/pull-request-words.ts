import { aheadOfRemote, OLDER, type pullRequestFacts } from "./git.js";

/** What was pushed is on GitHub, and the pull request was not found all the same; and where one is open, that it was not brought up to date. */
const PUSHED = "推上去了，但", NOT_UPDATED = "PR 没更新成：";

/**
 * What is written down when a pull request was asked for and is not there. Where one is open it was to be brought up to date: it is there, so it is
 * not said to be missing; nor to be out of date once the push went through, whatever became of it. The client knows each way of saying it by how it begins.
 */
export const pullRequestProblem = ({ pushed, missing }: Pick<Awaited<ReturnType<typeof pullRequestFacts>>, "pushed" | "missing">, open: boolean): string =>
  !open ? `没建成 PR：${missing}` : pushed ? `${PUSHED}${pushed === "none" ? " PR 可能已经关了或者合了。" : missing}` : `${NOT_UPDATED}${missing}`;

/**
 * What was written down, said of the working directory as it is now: both of these were written when everything in it was committed
 * (`pullRequestFacts` looks at that first), so what is not committed now was changed since. Any other words are given as they are. Nothing is stored.
 */
export async function problemNow(problem: string | null, { cwd, branch, files }: { cwd: string; branch: string | null; files: number }): Promise<string | null> {
  const pushed = problem?.startsWith(PUSHED), older = problem === NOT_UPDATED + OLDER;
  if (!pushed && !older) return problem;
  const ahead = branch ? await aheadOfRemote(cwd, branch) : null;
  // None ahead: it got there since, without being asked for again.
  if (files) return pushed || ahead === 0 ? `${PUSHED}后来又改了 ${files} 个文件，还没推。` : `${NOT_UPDATED}GitHub 上还是旧的一版，后来又改了 ${files} 个文件。`;
  if (pushed) return ahead ? `${PUSHED}后来又有新的提交，还没推。` : problem;
  return ahead === 0 ? null : problem;
}
