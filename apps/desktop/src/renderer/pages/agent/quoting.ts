/** A sentence of the conversation as a place to point at: who said it and how it begins, when, and its words. */
import { fitted, type Pointed } from "../../../shared/pointed";

const mostOpening = 20;

/** `at`: when it was said, as it is written beside it; null: not known, and nothing says when. */
export function saidPointed(who: string, at: string | null, quote: string): Pointed {
  // Blank lines around go; the first line's own indentation stays, it may be code.
  const words = quote.replace(/^(\s*\n)+/, "").replace(/\s+$/, "");
  const first = Array.from((words.split("\n")[0] ?? "").replace(/\s+/g, " ").trim());
  const opening = first.length > mostOpening ? `${first.slice(0, mostOpening).join("")}…` : first.join("");
  return fitted({ kind: "said", label: `${who}：${opening}`, where: at ? [at] : [], quote: words });
}
