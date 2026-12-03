import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

// The interface fonts are under the SIL Open Font License, which asks that the licence travel with the fonts: the build puts its full text
// beside the files it serves (dist/licenses/), and 项目设置 → 线上版本 → 第三方许可 shows the same text (features/settings/ThirdPartyLicences.tsx).
const fontLicences = [["OFL-barlow.txt", "OFL-barlow.txt"], ["OFL-barlow-semi-condensed.txt", "OFL.txt"]];
const licences = {
  name: "evoloop-font-licences",
  apply: "build",
  generateBundle() {
    for (const [name, source] of fontLicences)
      this.emitFile({ type: "asset", fileName: `licenses/${name}`, source: readFileSync(fileURLToPath(new URL(`../../packages/ui/src/fonts/${source}`, import.meta.url)), "utf8") });
  },
};

export default defineConfig({
  plugins: [tailwindcss(), licences],
  base: "/",
  server: {
    proxy: { "/api": process.env.EVOLOOP_API_TARGET || "http://127.0.0.1:4318" },
  },
});
