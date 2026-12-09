import { Fragment } from "react";
import { appPath } from "../../shared/appPath";
import { firstVisibleSentence, reasonSentence, todayText } from "../../shared/readerText";
import { legacyWorkbenchRoute } from "../../shared/ui/legacyWorkbenchLink";
import { markdownFor } from "../../shared/ui/markdownContent";
import { pageLink } from "../../shared/ui/pageBlocks";
import { useBriefFormatter } from "./TaskActor";

type Part = { text: string; href: string | null };

/** Keep destinations separate from displayed words throughout redaction and sentence shortening. */
function proseParts(source: string, projectId: string, sentence: boolean): Part[] {
  if (!source.includes("[")) return [{ text: sentence ? reasonSentence(source) : source.replace(/\*\*|__/g, ""), href: null }];
  const input = sentence ? source.replace(/^\s*(?:打回|退回)原因\s*[:：]\s*/u, "") : source;
  const children = markdownFor(projectId).parseInline(input, {})[0]?.children ?? [];
  const parts: Part[] = [];
  let currentLink: Part | null = null;
  for (const token of children) {
    if (token.type === "link_open") {
      const destination = token.attrGet("href") ?? "";
      currentLink = { text: "", href: legacyWorkbenchRoute(destination, projectId) ?? appPath(destination) ?? destination };
      parts.push(currentLink);
    } else if (token.type === "link_close") currentLink = null;
    else {
      const text = token.type === "softbreak" || token.type === "hardbreak" ? "\n" : token.content;
      if (!text) continue;
      const previous = parts.at(-1);
      if (currentLink) currentLink.text += text;
      else if (previous?.href === null) previous.text += text;
      else parts.push({ text, href: null });
    }
  }
  if (!sentence) return parts;
  for (const part of parts) {
    // Keep word boundaries across anchors while applying the same wording as the other task summaries.
    part.text = part.text.replace(/\S[\s\S]*\S|\S/u, words => todayText(words));
  }
  let remaining = firstVisibleSentence(parts.map(part => part.text).join("")).replace(/[。.！!？?]+$/u, "").length;
  for (const part of parts) {
    part.text = part.text.slice(0, remaining);
    remaining -= part.text.length;
  }
  return parts;
}

export function TaskProse({ projectId, text, sentence = false }: { projectId: string; text: string; sentence?: boolean }) {
  const format = useBriefFormatter(projectId);
  return <>{proseParts(text, projectId, sentence).map((part, i) => {
    if (!part.text) return null;
    const label = format(part.text.replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "关联记录"));
    return part.href ? <a key={i} href={part.href} className={`${pageLink} underline underline-offset-2`}>{label}</a> : <Fragment key={i}>{label}</Fragment>;
  })}</>;
}
