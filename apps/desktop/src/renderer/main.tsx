import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ask } from "./data/hooks";
import "./main.css";

// Overlays of @evoloop/ui add one <style> while they are open; the page's policy lets it in by this nonce only.
(globalThis as { __webpack_nonce__?: string }).__webpack_nonce__ = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? "";

window.addEventListener("online", () => { void ask("network.back", {}); });
createRoot(document.getElementById("root")!).render(<App />);
