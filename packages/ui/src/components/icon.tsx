import * as React from "react";
import { cn } from "../lib/cn";

/*
 * The icons of the design canvas (docs/frontend/visual-language-design.md, 形状、图标与数字): a 1.7px line in the current
 * colour and, where the drawing has one, a faint fill of the same colour, so an icon is two-tone without a second colour.
 * The paths are the canvas's own, on a 24 by 24 grid; an icon the canvas does not draw stays with the icon library.
 */
interface Shape {
  line: React.ReactNode;
  /** The faint fill behind the line, where the canvas draws one. */
  fill?: React.ReactNode;
  /** The grid, when it is not 24 by 24, and the line width drawn on it. */
  box?: number;
  width?: number;
}

const shieldPath = "M12 3.5 18.5 6v5.5c0 4-2.7 7.2-6.5 8.5-3.8-1.3-6.5-4.5-6.5-8.5V6z";

const shapes = {
  // The three spaces.
  today: {
    fill: <path d="M7 17a5 5 0 0 1 10 0Z" />,
    line: <path d="M3.5 17h17M7 17a5 5 0 0 1 10 0M12 6.5V9M5.3 10.3l1.7 1.7M18.7 10.3 17 12M8.5 20.5h7" />,
  },
  // 今天 as a row of the inner rail: the same sunrise without the two rays, which belong to the space's own icon.
  "today-plain": {
    fill: <path d="M7 17a5 5 0 0 1 10 0Z" />,
    line: <path d="M3.5 17h17M7 17a5 5 0 0 1 10 0M12 6.5V9M8.5 20.5h7" />,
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

  // Sections and the settings menu.
  grid: { line: <><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /></> },
  "id-card": { line: <><rect x="4" y="5" width="16" height="14" rx="3" /><circle cx="9.5" cy="11" r="2" /><path d="M6.5 16c.6-1.4 1.7-2 3-2s2.4.6 3 2M15 10h3M15 13.5h3" /></> },
  history: { line: <path d="M5 12a7 7 0 1 0 2.3-5.2M5 5v3.5h3.5M12 8.5V12l2.5 1.5" /> },
  // The 复盘 seat in an avatar: the same turn back without the clock hands, which a 16px figure cannot hold.
  replay: { line: <path d="M5 12a7 7 0 1 0 2.3-5.2M5 5v3.5h3.5" /> },
  document: { line: <path d="M7 4h7l4 4v12H7zM14 4v4h4M10 13h5M10 16.5h5" /> },
  file: { line: <path d="M7 4h7l4 4v12H7zM14 4v4h4" /> },
  calendar: { line: <><rect x="4" y="5.5" width="16" height="14.5" rx="3" /><path d="M4 10.5h16M8.5 3.5v4M15.5 3.5v4M12 13.5v2.5l1.8 1" /></> },
  sliders: { line: <><path d="M4 8h8M18 8h2M4 16h2M12 16h8" /><circle cx="15" cy="8" r="2.5" /><circle cx="9" cy="16" r="2.5" /></> },
  plug: { line: <path d="M9 4v4M15 4v4M7 8h10v3a5 5 0 0 1-10 0zM12 16v4" /> },
  chats: { line: <path d="M4 6h11v8H9l-3 2.5V14H4zM15 10h5v7h-2v2l-2.5-2H12" /> },
  receipt: { line: <path d="M7 4h10v16l-2.5-1.5L12 20l-2.5-1.5L7 20zM10 9h4M10 12.5h4" /> },
  tag: { line: <><path d="M4 12V5h7l9 9-7 7z" /><circle cx="8.5" cy="9.5" r="1.2" /></> },
  palette: { line: <><path d="M12 4a8 8 0 1 0 0 16c1.5 0 2-1 1.5-2.2-.6-1.5.3-2.8 2-2.8H17a3 3 0 0 0 3-3c0-4.4-3.6-8-8-8z" /><circle cx="8.5" cy="11" r="1" /><circle cx="12" cy="8" r="1" /><circle cx="15.5" cy="10.5" r="1" /></> },
  swap: { line: <path d="M5 8h13M14 4l4 4-4 4M19 16H6M10 12l-4 4 4 4" /> },
  "sign-out": { line: <path d="M10 5H6v14h4M14 8l4 4-4 4M18 12H10" /> },
  person: { line: <><circle cx="12" cy="9" r="3.5" /><path d="M5.5 19.5c.8-3.3 3.4-5 6.5-5s5.7 1.7 6.5 5" /></> },

  // What a thing is: the kinds of to-do, of outcome and of duty.
  "shield-check": { fill: <path d={shieldPath} />, line: <path d={`${shieldPath}M9 11.8l2.2 2.2 4-4.2`} /> },
  shield: { line: <path d={shieldPath} /> },
  branch: { line: <path d="M12 20v-7M12 13 6.5 7.5M12 13l5.5-5.5M6.5 4.5v3h3M17.5 4.5v3h-3" /> },
  message: { line: <path d="M5 6h14v10h-8l-4 3.5V16H5z" /> },
  "message-question": { line: <><path d="M5 6h14v10h-8l-4 3.5V16H5z" /><path d="M10.2 10a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3" /></> },
  help: { line: <><circle cx="12" cy="12" r="8" /><path d="M9.8 9.5a2.3 2.3 0 1 1 3.4 2c-.8.5-1.2 1-1.2 2M12 16.5v.2" /></> },
  trend: { line: <><path d="M4 18l5-6 4 3 7-9" /><path d="M15 6h5v5" /></> },
  compass: { line: <><circle cx="12" cy="12" r="8" /><path d="m15 9-2 4.5-4 1.5 2-4.5z" /></> },
  flag: { line: <path d="M6 20.5V4.5M6 5h11l-2.5 3.5L17 12H6" /> },
  // Leader's figure in an avatar: the flag with its pole one unit in, so it sits in the middle of the square.
  leader: { line: <path d="M7 20.5V4.5M7 5h10l-2.5 3.5L17 12H7" /> },
  target: { line: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" /></> },
  checkbox: { line: <><rect x="4" y="4" width="16" height="16" rx="4" /><path d="m8.5 12 2.5 2.5 4.5-5" /></> },
  next: { line: <path d="M5 6v6a3 3 0 0 0 3 3h10M14 11l4 4-4 4" /> },
  code: { line: <path d="m9 8-4 4 4 4M15 8l4 4-4 4" /> },
  "search-check": { line: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.2-4.2M8.5 11l1.8 1.8 3.2-3.3" /></> },
  cycle: { line: <path d="M5 11a7 7 0 0 1 12.5-3.5M19 13a7 7 0 0 1-12.5 3.5M17.5 4v3.5H14M6.5 20v-3.5H10" /> },
  image: { line: <><rect x="4" y="5" width="16" height="14" rx="3" /><circle cx="9" cy="10" r="1.5" /><path d="m5 17 4.5-4 3.5 3 2.5-2 3.5 3" /></> },
  merge: { line: <><circle cx="7" cy="6" r="2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="9" r="2" /><path d="M7 8v8M17 11c0 3-3 3.5-8 4.5" /></> },
  box: { line: <path d="M4.5 8 12 4l7.5 4v8L12 20l-7.5-4zM4.5 8 12 12l7.5-4M12 12v8" /> },
  library: { line: <path d="M5 5h5v14H5zM10 5h4v14h-4zM15.5 6.5l3.5-1 3 12-3.5 1z" /> },
  star: { line: <path d="M12 4l2.2 5.3L20 10l-4.3 3.7L17 19.5 12 16.5 7 19.5l1.3-5.8L4 10l5.8-.7z" /> },

  // Readings and states.
  lines: { line: <path d="M4 7h16M4 12h16M4 17h10" /> },
  bars: { line: <path d="M5 19V9M10 19V5M15 19v-7M20 19v-4" /> },
  gauge: { line: <path d="M4 15a8 8 0 0 1 16 0M12 15l3.5-5" /> },
  // The drawings draw the clock three ways; this is the one TodayE (the earliest due date) and TeamE (a trial due) share (inventory A17).
  clock: { line: <><circle cx="12" cy="12" r="7.5" /><path d="M12 8v4l2.5 1.5" /></> },
  // The hollow circle of a to-do (WorkE's task list and 关闭后下一步, four times; AgentE's 业务层 label draws it 0.5 smaller).
  circle: { line: <circle cx="12" cy="12" r="8" /> },
  warning: { line: <path d="M12 4.5 20.5 19h-17zM12 10v4M12 16.5v.2" /> },
  check: { line: <path d="m5 12.5 4.5 4.5L19 7.5" /> },
  // A step that failed: drawn as an X, never as the check.
  x: { line: <path d="M7 7l10 10M17 7 7 17" /> },
  // The open arc of "in progress"; with `spin` it is the mark of the step being done right now.
  progress: { line: <path d="M12 4a8 8 0 1 1-8 8" /> },

  // Actions.
  search: { line: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.2-4.2" /></> },
  refresh: { line: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v3.2h-3.2" /> },
  plus: { line: <path d="M12 5v14M5 12h14" /> },
  pencil: { line: <path d="m14 5 5 5-9.5 9.5H4.5v-5z" /> },
  paperclip: { line: <path d="M20 11.5 12.5 19a4.5 4.5 0 0 1-6.4-6.4l7.8-7.8a3 3 0 0 1 4.3 4.3l-7.8 7.8a1.5 1.5 0 0 1-2.1-2.1l7-7" /> },
  "arrow-up": { line: <path d="M12 19V5M6 11l6-6 6 6" /> },
  "arrow-right": { line: <path d="M5 12h13M13 7l5 5-5 5" /> },
  "chevron-right": { line: <path d="m9.5 6.5 5.5 5.5-5.5 5.5" /> },
  "chevrons-vertical": { line: <path d="m8 10 4-4 4 4M8 14l4 4 4-4" /> },
  "panel-right": { line: <><rect x="3.5" y="5" width="17" height="14" rx="3" /><path d="M14.5 5v14" /></> },

  // What an agent's step did, beside file (read) and pencil (edit): run a command, list a folder, look on the web.
  terminal: { line: <><rect x="3.5" y="5" width="17" height="14" rx="3" /><path d="m7.5 10 2.5 2-2.5 2M12.5 14.5h4" /></> },
  folder: { line: <path d="M4 7.5a2 2 0 0 1 2-2h3.5l2 2H18a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /> },
  globe: { line: <><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c2.2 2.3 3.2 5 3.2 8s-1 5.7-3.2 8c-2.2-2.3-3.2-5-3.2-8s1-5.7 3.2-8z" /></> },

  // The empty tray of "nothing here yet", drawn on a 48 grid with a 2px line.
  tray: { box: 48, width: 2, line: <path d="M8 28 13 12h22l5 16v8H8zM8 28h10a6 6 0 0 0 12 0h10" /> },
} satisfies Record<string, Shape>;

export type IconName = keyof typeof shapes;

/** Every icon name, for the sample page and tests. */
export const iconNames = Object.keys(shapes) as IconName[];

export interface IconProps extends Omit<React.SVGAttributes<SVGSVGElement>, "name" | "fill" | "stroke"> {
  name: IconName;
  /** Pixel size: 16 beside text, 20 in a row or tile, 22 on the space rail. */
  size?: number | undefined;
  /** Draw the faint fill where the icon has one. On by default; the narrow tab bar turns it off for the spaces the reader is not in. */
  filled?: boolean | undefined;
  /** Line width on the 24 grid. 1.7 by default; small status marks use 2.4. */
  strokeWidth?: number | undefined;
  /** Turns the icon steadily: only for the mark of a step in progress. Stops under 减少动态效果. */
  spin?: boolean | undefined;
  /** Accessible name. Omit when the meaning is printed beside the icon; the icon is then hidden from screen readers. */
  label?: string | undefined;
}

/** A two-tone icon from the design canvas. It takes the colour of the text around it. */
export function Icon({ name, size = 20, filled = true, strokeWidth, spin = false, label, className, ...props }: IconProps) {
  const shape: Shape = shapes[name];
  const box = shape.box ?? 24;
  return (
    <svg viewBox={`0 0 ${box} ${box}`} width={size} height={size} data-icon={name}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? shape.width ?? 1.7} strokeLinecap="round" strokeLinejoin="round"
      className={cn("shrink-0", spin && "step-spin", className)} {...props}>
      {filled && shape.fill && <g fill="currentColor" fillOpacity={0.18} stroke="none">{shape.fill}</g>}
      {shape.line}
    </svg>
  );
}
