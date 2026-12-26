/** What the viewer asks of the outside. The right half of a Session's page is given it with its reads; the chat asks the main process itself. */
export interface Keep {
  /** A picture drawn to PNG, onto the clipboard. Null: it is there; else why not. */
  copy(png: Uint8Array): Promise<string | null>;
  /** Into the downloads folder, under this name or one like it. */
  save(name: string, bytes: Uint8Array): Promise<{ id: string; name: string } | { message: string }>;
  reveal(id: string): void;
}
/** The bytes of a picture the service keeps, or the code and sentence it was refused with. */
export type Loaded = { bytes: Uint8Array; mediaType: string } | { code: string | null; message: string };
