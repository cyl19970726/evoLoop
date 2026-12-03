import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The theme adds font sizes (text-caption … text-display), colours (text-text-secondary, bg-field …), radii
// (rounded-seg, rounded-tile-lg …) and shadows (shadow-card, shadow-chosen). Without this, tailwind-merge reads
// text-small as a colour and drops whichever of it and text-foreground comes first, and keeps both of two radii.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["row", "seg", "seg-item", "tile-lg", "tile-sm"],
      shadow: ["card", "chosen", "track", "menu", "button"],
    },
    classGroups: {
      // Every --text-* of theme.css; packages/ui/test/components.test.ts fails when one is added there and not here.
      "font-size": [{ text: ["tab", "caption", "label", "small", "figure", "date", "figure-large", "body", "heading", "title", "display"] }],
    },
  },
});

/** Joins class names and lets later Tailwind utilities override earlier ones. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
