import type { ReactNode } from "react";

/** The line icons of the canvas, 16 by 16. */
const shapes = {
  today: <path d="M3 11.5h10M4.5 9a3.5 3.5 0 017 0M8 3v1.2M3.6 5.2l.9.9M12.4 5.2l-.9.9" />,
  task: <><rect x="2.8" y="2.8" width="10.4" height="10.4" rx="2" /><path d="M5.4 8.2l1.8 1.8 3.4-3.8" /></>,
  doc: <><path d="M4.5 2.5h4.8L12 5.2v8.3H4.5z" /><path d="M9 2.8v2.7h2.8M6.5 8.5h3.5M6.5 10.8h3.5" /></>,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2.2 1.4" /></>,
  back: <path d="M10 3.5L5.5 8l4.5 4.5" />,
  down: <path d="M4 6l4 4 4-4" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  search: <><circle cx="7" cy="7" r="3.8" /><path d="m9.7 9.7 3.3 3.3" /></>,
  team: <><circle cx="8" cy="4.5" r="1.7" /><circle cx="4" cy="11.5" r="1.7" /><circle cx="12" cy="11.5" r="1.7" /><path d="M8 6.2V8M8 8H4v1.8M8 8h4v1.8" /></>,
  pane: <><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="M10 3v10" /></>,
  more: <path d="M4 8h.01M8 8h.01M12 8h.01" strokeWidth="2.4" />,
} satisfies Record<string, ReactNode>;
export function LineIcon({ name, size = 16 }: { name: keyof typeof shapes; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">{shapes[name]}</svg>;
}
