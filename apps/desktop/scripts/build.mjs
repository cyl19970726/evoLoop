#!/usr/bin/env node
// Builds dist/: main.cjs and preload.cjs (each one file, everything but Electron and Node inside) and renderer/ (the pages).
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as buildPages } from "vite";

const at = path => fileURLToPath(new URL(`../${path}`, import.meta.url));
rmSync(at("dist"), { recursive: true, force: true });
const common = { bundle: true, platform: "node", format: "cjs", target: "node24", external: ["electron"], legalComments: "none", minify: true, keepNames: true, logLevel: "warning" };
await build({ ...common, entryPoints: [at("src/main/main.ts")], outfile: at("dist/main.cjs") });
await build({ ...common, entryPoints: [at("src/preload/preload.ts")], outfile: at("dist/preload.cjs") });
await buildPages({ configFile: at("vite.config.mjs"), logLevel: "error" });
// The fonts of @evoloop/ui are under the SIL Open Font License, which asks that its text travel with them.
mkdirSync(at("dist/renderer/licenses"), { recursive: true });
for (const name of ["OFL-barlow.txt", "OFL.txt"]) copyFileSync(fileURLToPath(import.meta.resolve(`@evoloop/ui/fonts/${name}`)), at(`dist/renderer/licenses/${name}`));
