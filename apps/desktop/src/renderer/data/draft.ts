import { ask } from "./store";

/** Puts words into a draft from outside its box, or takes them out (empty): in the box, if one is on screen. */
export function writeDraft(spaceId: string, key: string, text: string): void {
  const box = DraftBox.shown(spaceId, key);
  if (box) box.type(text); else void ask("draft.write", { spaceId, key, text });
}

/** A draft as it is now: in its box when one is on screen, which is ahead of what a reading under way brings. */
export async function draftText(spaceId: string, key: string): Promise<string> {
  const reply = await ask("draft.read", { spaceId, key });
  return DraftBox.shown(spaceId, key)?.kept() ?? (reply.ok ? reply.value.text : "");
}

/** What one input box shows of a draft, and what the person types into it. */
export class DraftBox {
  /** The boxes on screen, so words put back into a draft from elsewhere appear there. */
  private static readonly boxes = new Map<string, DraftBox>();
  static shown(spaceId: string, key: string): DraftBox | undefined { return DraftBox.boxes.get(`${spaceId}:${key}`); }

  private value = "";
  /** The person was faster than the reading of what was there before. */
  private typed = false;
  /** What was there before has been read, or written over. */
  private known = false;
  private readonly listeners = new Set<() => void>();
  constructor(private readonly spaceId: string, private readonly key: string) {}
  private get name(): string { return `${this.spaceId}:${this.key}`; }

  readonly text = (): string => this.value;
  /** Undefined until it is known: for what is changed in parts, and would lose the parts not read yet. */
  readonly kept = (): string | undefined => this.known ? this.value : undefined;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    DraftBox.boxes.set(this.name, this);
    const { spaceId, key } = this;
    void ask("draft.read", { spaceId, key }).then(reply => { if (reply.ok && !this.typed && this.listeners.size) this.put(reply.value.text); });
    return () => { this.listeners.delete(listener); if (!this.listeners.size && DraftBox.boxes.get(this.name) === this) DraftBox.boxes.delete(this.name); };
  };
  /** The main process has it before this returns: the application may be quit right after. It decides when to write to the disk. */
  readonly type = (text: string): void => { this.show(text); void ask("draft.write", { spaceId: this.spaceId, key: this.key, text }); };
  show(text: string): void { this.typed = true; this.put(text); }
  private put(text: string): void { if (this.known && this.value === text) return; this.known = true; this.value = text; for (const listener of this.listeners) listener(); }
}
