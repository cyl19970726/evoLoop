import { cardSurface, cn } from "@evoloop/ui";
// The card of the agent's right column (docs/frontend/visual-language-design.md 表面): 14px corners, a 1px line, the raised
// surface, and a small heading with its icon. Its own module, so the usage block that 统筹安排 shares does not pull the panel in.
export const panelCard = cn(cardSurface, "flex min-w-0 flex-col gap-2.5 p-3.5");
export const panelCardHeading = "flex min-w-0 items-center gap-1.5 text-label font-semibold text-text-secondary";
