/** Copying and keeping a picture through the main process of the application. */
import { ask } from "../../data/store";
import type { Keep } from "./keep";

export const keepHere: Keep = {
  copy: async png => { const reply = await ask("picture.copy", { png: png as Uint8Array<ArrayBuffer> }); return reply.ok ? null : reply.error.message; },
  save: async (name, bytes) => { const reply = await ask("picture.save", { name, bytes: bytes as Uint8Array<ArrayBuffer> }); return reply.ok ? reply.value : { message: reply.error.message }; },
  reveal: id => void ask("picture.reveal", { id }),
};
