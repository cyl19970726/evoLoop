import { ask } from "./store";

/** What one input box shows of a draft, and what the person types into it. */
export class DraftBox {
  /** The boxes on screen, so words put back into a draft from elsewhere appear there. */
  private static readonly boxes = new Map<string, DraftBox>();
  static shown(spaceId: string, key: string): DraftBox | undefined { return DraftBox.boxes.get(`${spaceId}:${key}`); }

  private value = "";
  /** The person was faster than the reading of what was there before. */
  private typed = false;
  private readonly listeners = new Set<() => void>();
  constructor(private readonly spaceId: string, private readonly key: string) {}
  private get name(): string { return `${this.spaceId}:${this.key}`; }

  readonly text = (): string => this.value;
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
  private put(text: string): void { if (this.value === text) return; this.value = text; for (const listener of this.listeners) listener(); }
}
