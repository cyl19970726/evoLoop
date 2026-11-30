// The three space icons as drawn on the design canvas (docs/frontend/visual-language-design.md, 形状、图标与数字): a 1.7px
// line with a faint fill of the same colour. 今天 is a sunrise, 工作 a task card with a tick, 团队 one node above two.
import type { ReactNode } from "react";
import type { Space } from "./spaces";

const shapes: Record<Space, { fill: ReactNode; line: ReactNode }> = {
  today: {
    fill: <path d="M7 17a5 5 0 0 1 10 0Z" />,
    line: <path d="M3.5 17h17M7 17a5 5 0 0 1 10 0M12 6.5V9M5.3 10.3l1.7 1.7M18.7 10.3 17 12M8.5 20.5h7" />,
  },
  work: {
    fill: <rect x="4" y="4" width="16" height="16" rx="4" />,
    line: <><rect x="4" y="4" width="16" height="16" rx="4" /><path d="m8 10.2 1.7 1.7L13 8.6M8 15.5h8" /></>,
  },
  team: {
    fill: <circle cx="12" cy="6.5" r="2.8" />,
    line: <><circle cx="12" cy="6.5" r="2.8" /><circle cx="6" cy="18" r="2.3" /><circle cx="18" cy="18" r="2.3" />
      <path d="M12 9.3v3.2M6 15.7v-1.2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1.2" /></>,
  },
};

/** `filled` adds the faint fill: always on the wide rail, on the narrow tab bar only for the space the reader is in. */
export function SpaceIcon({ space, size = 22, filled = true }: { space: Space; size?: number; filled?: boolean }) {
  const shape = shapes[space];
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" data-space-icon={space} className="shrink-0"
    fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
    {filled && <g fill="currentColor" fillOpacity={0.18} stroke="none">{shape.fill}</g>}
    {shape.line}
  </svg>;
}
