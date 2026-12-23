import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL("src/renderer", import.meta.url)),
  base: "./",
  plugins: [tailwindcss()],
  build: {
    outDir: fileURLToPath(new URL("dist/renderer", import.meta.url)), emptyOutDir: true,
    // One known browser: the one inside Electron. Nothing is inlined, so the page's policy needs no exception for data: scripts or fonts.
    target: "chrome156", assetsInlineLimit: 0, modulePreload: { polyfill: false },
  },
});
