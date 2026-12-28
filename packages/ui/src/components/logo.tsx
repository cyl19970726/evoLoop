import * as React from "react";

// The mark as the design canvas draws it (board 125): a white visor with two eyes looking up, on a full rounded square, on a 64 grid.
const visor = "M20 20.5c6.1 0 8.9 4.5 12 4.5s5.9-4.5 12-4.5c6.4 0 11 4.9 11 11.5S50.4 43.5 44 43.5c-6.1 0-8.9-4.5-12-4.5s-5.9 4.5-12 4.5C13.6 43.5 9 38.6 9 32s4.6-11.5 11-11.5Z";
/** Eyes as [x, y, radius]. */
type Eyes = ReadonlyArray<readonly [number, number, number]>;
const eyes: Eyes = [[22.2, 31.6, 5.3], [44.2, 31.6, 5.3]], lights: Eyes = [[24.1, 29.6, 1.7], [46.1, 29.6, 1.7]], smallEyes: Eyes = [[22, 31.8, 6], [44, 31.8, 6]];
const circles = (list: Eyes) => list.map(([cx, cy, r]) => <circle key={cx} cx={cx} cy={cy} r={r} />);

export interface LogoProps {
  /** Pixel size, 34 by default. At 24 and below the visor is drawn larger and the eyes have no light in them, so it stays legible. */
  size?: number | undefined;
  /** Accessible name; omit when the logo sits inside a link that already has one. */
  label?: string | undefined;
  className?: string | undefined;
}

/** The product's mark, drawn with its own --logo tokens: the same in light and dark themes, and never the link colour.
 * It avoids `cn` so the login page can show it without loading the rest of the design system. */
export function Logo({ size = 34, label, className }: LogoProps): React.JSX.Element {
  // Each mark has a gradient of its own. React's ids hold characters that `url(#…)` does not take, so only letters and digits stay.
  const ground = `logo${React.useId().replace(/[^A-Za-z0-9]/g, "")}`, small = size <= 24;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={className ? `block shrink-0 ${className}` : "block shrink-0"}>
      <defs><linearGradient id={ground} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--logo-top)" /><stop offset="1" stopColor="var(--logo)" /></linearGradient></defs>
      <rect width="64" height="64" rx="15" fill={`url(#${ground})`} />
      <g transform={small ? "translate(32 32) scale(1.14) translate(-32 -32)" : undefined}>
        <path d={visor} fill="var(--on-logo)" />
        <g fill="var(--logo-eye)">{circles(small ? smallEyes : eyes)}</g>
        {!small && <g fill="var(--on-logo)">{circles(lights)}</g>}
      </g>
    </svg>
  );
}
