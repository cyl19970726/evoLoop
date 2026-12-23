import type { RuntimeHistoryItem } from "@evoloop/contracts/runtime";

type BlockType = "text" | "thinking" | "redacted_thinking";
interface Block { type: BlockType; text: string; whole: boolean }
interface Message { id: unknown; key: string; blocks: Map<number, Block> }
/** What one stream event changes: a block's first words, more words, or a block that will never be finished. */
export type StreamedChange = { kind: "start" | "dropped"; item: RuntimeHistoryItem } | { kind: "more"; type: "text" | "thinking"; itemId: string; text: string };

const itemOf = (id: string, type: BlockType, text: string): RuntimeHistoryItem => type === "text"
  ? { id, type: "agentMessage", text, phase: "commentary" } : { id, type: "reasoning", source: "thinking", text, redacted: false };

/**
 * The text and thinking blocks of one Turn while the model writes them.
 *
 * An Item is named after the model message and the block's place in it. Both are known from the first word on, so the streamed Item and the
 * finished one are the same step. The SDK repeats each finished block as an assistant message of its own: same message ID, a new uuid, no place.
 * Ledgers written before this name Items after that uuid; they are read as they are.
 */
export class StreamedBlocks {
  private current: Message | null = null;
  private readonly seen = new Map<string, number>();

  private open(id: unknown, uuid: string): Message {
    const name = typeof id === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(id) ? id : uuid;
    // A gateway may give two messages one ID; the second must not write over the first.
    const count = (this.seen.get(name) ?? 0) + 1;
    this.seen.set(name, count);
    return this.current = { id, key: count === 1 ? name : `${name}~${count}`, blocks: new Map() };
  }

  /** One raw model event of the main thread. Tool input is never looked at: it can carry file contents or secrets. */
  accept(value: unknown, uuid: string): StreamedChange[] {
    const event = value as { type?: unknown; index?: unknown; message?: { id?: unknown }; content_block?: { type?: unknown }; delta?: Record<string, unknown> };
    if (event?.type === "message_start") { const dropped = this.drop(); this.open(event.message?.id, uuid); return dropped; }
    // Every finished block has been repeated by now. One that was not belongs to an answer that broke off; the CLI asks the model again.
    if (event?.type === "message_stop") return this.drop();
    const message = this.current, index = event?.index;
    if (!message || typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return [];
    if (event.type === "content_block_start") {
      const type = event.content_block?.type;
      if (type === "text" || type === "thinking" || type === "redacted_thinking") message.blocks.set(index, { type, text: "", whole: false });
      return [];
    }
    const block = message.blocks.get(index), delta = event.delta;
    if (event.type !== "content_block_delta" || !block || block.whole || !delta) return [];
    const text = block.type === "text" && delta.type === "text_delta" ? delta.text : block.type === "thinking" && delta.type === "thinking_delta" ? delta.thinking : null;
    if (typeof text !== "string" || !text || block.type === "redacted_thinking") return [];
    const first = !block.text, id = `${message.key}:${index}`;
    block.text += text;
    return [first ? { kind: "start", item: itemOf(id, block.type, text) } : { kind: "more", type: block.type, itemId: id, text }];
  }

  /** The identity of a finished block. One that was never streamed (the CLI fell back to a plain request) takes the next free place. */
  finish(messageId: unknown, uuid: string, type: BlockType, text: string): string {
    const message = this.current && this.current.id === messageId ? this.current : this.open(messageId, uuid);
    const open = [...message.blocks].filter(([, block]) => !block.whole && block.type === type);
    const found = open.find(([, block]) => block.text === text) ?? open[0];
    const index = found?.[0] ?? Math.max(-1, ...message.blocks.keys()) + 1;
    message.blocks.set(index, { type, text, whole: true });
    return `${message.key}:${index}`;
  }

  /** The blocks that showed words and will not be finished. */
  drop(): StreamedChange[] {
    const message = this.current;
    if (!message) return [];
    const left = [...message.blocks].filter(([, block]) => !block.whole);
    for (const [index] of left) message.blocks.delete(index);
    return left.filter(([, block]) => block.text).map(([index, block]) => ({ kind: "dropped", item: itemOf(`${message.key}:${index}`, block.type, block.text) }));
  }
}
