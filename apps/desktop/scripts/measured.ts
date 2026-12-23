/** What the scripts that measure have in common. */
import type { Page } from "./page";
import { wait } from "./page";

export async function login(page: Page, origin: string, token: string): Promise<void> {
  await page.until("登录 evoLoop");
  await page.type("input:not([type=password])", origin); await page.type("input[type=password]", token);
  await page.press("登录"); await page.until("客服"); await wait(3000);
}
export const agents = (page: Page) => page.read<string[]>(`[...document.querySelectorAll("nav[aria-label=团队] button")].map(item => item.innerText.trim().split("\\n")[0])`);

/** From the click to the frame in which rows of that conversation are on the screen. `blank`: frames before it in which the page was that agent's, and empty. */
export async function switchTo(page: Page, name: string): Promise<{ ms: number; blank: number }> {
  const found = await page.read<{ ms: number; blank: number } | null>(`new Promise(done => {
    const button = [...document.querySelectorAll("nav[aria-label=团队] button")].find(item => item.innerText.trim().split("\\n")[0] === ${JSON.stringify(name)});
    const from = performance.now(); let blank = 0;
    button.click();
    const look = () => {
      const there = document.querySelector("main").innerText.trim().startsWith(${JSON.stringify(name)}), rows = document.querySelectorAll("[aria-label=对话] [data-row]").length;
      // What is there at the start of a frame is painted at its end: the next frame's start is the first moment it is surely seen.
      if (there && rows) requestAnimationFrame(() => done({ ms: performance.now() - from, blank }));
      else if (performance.now() - from > 20000) done(null);
      else { if (there) blank += 1; requestAnimationFrame(look); }
    };
    requestAnimationFrame(look);
  })`);
  if (!found) throw new Error(`nothing of ${name} within 20 s`);
  return found;
}
/** Visits every agent once. */
export async function warm(page: Page): Promise<void> { for (const name of await agents(page)) { await switchTo(page, name); await wait(100); } }
