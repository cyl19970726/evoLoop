/** How long to wait before a reading that failed is tried again: 2, 4, 8 seconds and so on, never longer than a minute, and never for good. */
export class Again {
  private failed = 0;
  /** `firstMs`: for tests. */
  constructor(private readonly firstMs = 2000) {}
  next(): number { return Math.min(this.firstMs * 2 ** this.failed++, 60_000); }
  /** The soonest it is tried again when something new came meanwhile. */
  get soon(): number { return this.firstMs * 2; }
  reset(): void { this.failed = 0; }
}
