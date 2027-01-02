import { createContext, useContext } from "react";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { Pointed } from "../../../shared/pointed";
import type { Step } from "./rows";

/** What a row can do. The value stays the same while one chat is open, so rows are not drawn again for it. */
export interface ChatActions {
  /** The list of steps the strip on the box shows, by its record; null: it shows none. */
  barPlan: string | null;
  showPlan(): void;
  spaceId: string;
  /** The person at this computer. */
  me: string;
  /** No connection: nothing is said to be going on. */
  offline: boolean;
  /** A stop holds the agent: what is saved and not read is queued. */
  held: boolean;
  /** The Session being talked to now; null before there is one. */
  sessionId: string | null;
  /** Turns the person stopped from here. */
  byYou: ReadonlySet<string>;
  /** There is a button on this page that sets it going. */
  releasable: boolean;
  /** The box is below: what is asked about goes above it, and the button of a stop can stand in it. */
  boxed: boolean;
  /** The one reading stopped it: what they say next sets it going. */
  ownStop: boolean;
  /** It is being stopped, or was and stands: what the line of a message that waits says until it goes on. Null: its place in line. */
  halting: string | null;
  /** The message sent again by itself, of which the card under it says when and why; null: none. */
  told: string | null;
  /** Opens or closes a group of steps, or one step. */
  toggle(id: string): void;
  /** Reads one step's input and output. */
  readDetail(sessionKey: SessionKey, step: Step): void;
  /** Says something in this chat, as if typed. */
  say(content: string): void;
  /** The agent whose chat this is. */
  agentId: string;
  agentName: string;
  /** Points at a sentence of the conversation: it goes above the box with the next words. */
  askAbout(pointed: Pointed): void;
  /** Goes to a Task's page. Null: there is nowhere to go, or this is that page. */
  openTask(taskId: string): (() => void) | null;
  /** The agent whose Session this is, when it is another one than the open chat. */
  memberOfRole(roleId: string): { id: string; name: string } | null;
  /** Goes to another agent's chat. */
  openMember(memberId: string): void;
  /** Takes back a message the agent has not read. */
  /** Resolves with what to say when it did not go through. */
  withdraw(messageId: string): Promise<string | null>;
}
/**
 * What a step and a group of steps need of whoever draws them outside a chat: a review's steps (scene/Process.tsx). Inside a chat there is none,
 * and its own actions do.
 */
export interface StepActions extends Pick<ChatActions, "toggle" | "readDetail"> {
  /** The steps were taken in a copy of the files: a change is said to be one of the copy. */
  copy?: boolean;
}
export const StepsOf = createContext<StepActions | null>(null);
export function useStepActions(): StepActions {
  const own = useContext(StepsOf), chat = useContext(ChatContext);
  const value = own ?? chat;
  if (!value) throw new Error("steps are drawn inside a chat or given what they need");
  return value;
}
/** Where the page has a right half, opens its changes at a file; null: one whose path cannot be read, and only the changes are opened. */
export const OpenFile = createContext<((path: string | null) => void) | null>(null);
/**
 * What file links in a chat open. `need` asks for the working directory on the first full path. `openChanged` handles relative links to files
 * named by edit steps.
 */
export const OpenLinked = createContext<{ root: string | null; need(): void; open(path: string): void; openChanged(path: string): void } | null>(null);
/** The files changed in the conversation on screen. */
export const Changed = createContext<ReadonlySet<string>>(new Set<string>());

export const ChatContext = createContext<ChatActions | null>(null);
export function useChatActions(): ChatActions {
  const value = useContext(ChatContext);
  if (!value) throw new Error("rows are only drawn inside a chat");
  return value;
}
