/**
 * The first words of a Session that goes on from another one. Put together from what is on the page of that one, with no model writing them, and
 * the first thing seen in the new one.
 */
import type { WorkspaceMessage } from "@evoloop/contracts/session-timeline";
import type { ChatView } from "../../../shared/bridge";
import { readPointed } from "../../../shared/pointed";

const most = 600;
const cut = (text: string): string => {
  const all = Array.from(text.trim());
  return all.length > most ? `${all.slice(0, most).join("")}…` : all.join("");
};

/**
 * `me`: whose words these are. The first line is left out, and the name stands for it, where what was said first was not all read, or was not theirs:
 * the service opens a Session of its own for a pull request, with words of its own.
 */
export function points(title: string, chat: Pick<ChatView, "segments" | "older"> | null | undefined, me: string): string {
  const segments = chat?.segments ?? [], whole = chat?.older === "end" && !segments.some(segment => segment.unreadable);
  const messages = segments.flatMap(segment => segment.entries).filter((entry): entry is WorkspaceMessage => entry.kind === "message" && !!entry.body.trim());
  const opening = whole ? messages.find(entry => entry.role === "input") : undefined;
  const first = opening?.author.kind === "actor" && opening.author.id === me ? opening : undefined;
  const last = messages.findLast(entry => entry.role === "assistant" && entry.state !== "running");
  return [
    `接着“${title}”这个会话做。`,
    first && `我在那边说的第一句：\n${cut(readPointed(first.body)?.words ?? first.body)}`,
    last && `那边最后一次回话：\n${cut(last.body)}`,
    "代码从那边现在的样子起，没提交的也在。",
    "先看明白，说一下你打算怎么接着做，我说了再动手。",
  ].filter(Boolean).join("\n\n");
}
