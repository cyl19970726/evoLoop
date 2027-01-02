import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Look } from "../shared/bridge";

/** Light, dark or as the computer is, chosen in the sidebar's "…" (canvas board 149): kept on this computer only, and not gone with signing
 * out. Nothing chosen is dark. The page's policy lets in no script of its own, so the page is served with it written in (page.ts). */
export function keptLook(dir: string, systemDark: () => boolean) {
  const path = join(dir, "look");
  let look: Look = "dark";
  try { const kept = readFileSync(path, "utf8").trim(); if (kept === "light" || kept === "system") look = kept; } catch { /* Nothing chosen. */ }
  const dark = () => look === "dark" || look === "system" && systemDark();
  return {
    written: (html: string) => html.replace('data-theme="dark" data-look="dark"', `data-theme="${dark() ? "dark" : "light"}" data-look="${look}"`),
    /** The window before the page has drawn in it: the page's own ground, so that opening it does not flash the other. */
    ground: () => dark() ? "#111214" : "#ffffff",
    keep(next: Look): void {
      look = next;
      try { mkdirSync(dir, { recursive: true }); writeFileSync(path, next); } catch { /* It stands until the application is quit. */ }
    },
  };
}
