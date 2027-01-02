import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ask } from "./data/hooks";
import { followLook } from "./shell/look";
import "./main.css";

// Overlays of @evoloop/ui add one <style> while they are open; the page's policy lets it in by this nonce only.
(globalThis as { __webpack_nonce__?: string }).__webpack_nonce__ = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? "";

followLook();
window.addEventListener("online", () => { void ask("network.back", {}); });
// A file let go where nothing takes it does nothing at all: it is never opened in place of the page.
const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");
window.addEventListener("dragover", event => { if (carriesFiles(event) && !event.defaultPrevented) { event.preventDefault(); event.dataTransfer!.dropEffect = "none"; } });
window.addEventListener("drop", event => { if (carriesFiles(event)) event.preventDefault(); });
createRoot(document.getElementById("root")!).render(<App />);
