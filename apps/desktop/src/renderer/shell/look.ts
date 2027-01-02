import { useSyncExternalStore } from "react";
import type { Look } from "../../shared/bridge";
import { ask } from "../data/store";

export const looks: ReadonlyArray<readonly [Look, string]> = [["light", "浅色"], ["dark", "深色"], ["system", "跟着电脑"]];
const root = () => document.documentElement;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const chosen = (): Look => root().dataset.look === "light" ? "light" : root().dataset.look === "system" ? "system" : "dark";
const systemDark = () => matchMedia("(prefers-color-scheme: dark)");

function wear(): void {
  const look = chosen(), theme = look === "system" ? systemDark().matches ? "dark" : "light" : look;
  if (root().dataset.theme === theme) return;
  // At once: nothing fades from one to the other (the design's words), and nothing is drawn anew, so what is typed and where one has scrolled stay.
  root().toggleAttribute("data-switching", true);
  root().dataset.theme = theme;
  requestAnimationFrame(() => requestAnimationFrame(() => root().toggleAttribute("data-switching", false)));
}

/** Once, as the page starts: the computer's own changes are followed while that is what was chosen. */
export function followLook(): void { systemDark().addEventListener("change", wear); wear(); }

export function choose(look: Look): void {
  root().dataset.look = look;
  wear();
  listeners.forEach(listener => listener());
  void ask("look.set", { look });
}
export const useLook = (): Look => useSyncExternalStore(subscribe, chosen);
