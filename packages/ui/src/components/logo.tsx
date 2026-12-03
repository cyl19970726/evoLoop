import * as React from "react";

// The loop as the design canvas draws it (方向 E, the outer rail): a closed figure of eight in the middle of a full rounded square, on a 36 grid.
const loop = "M10.5 18c0-2.6 1.9-4.3 4.1-4.3 4.4 0 2.7 8.6 7.1 8.6 2.2 0 4.1-1.7 4.1-4.3s-1.9-4.3-4.1-4.3c-4.4 0-2.7 8.6-7.1 8.6-2.2 0-4.1-1.7-4.1-4.3Z";

export interface LogoProps {
  /** Pixel size: 34 on the outer rail, as drawn. At 24 and below the loop is drawn thicker so it stays legible. */
  size?: number | undefined;
  /** Accessible name; omit when the logo sits inside a link that already has one. */
  label?: string | undefined;
  className?: string | undefined;
}

/** The loop mark, drawn with its own --logo tokens (blue) so it follows light and dark themes but not the link colour.
 * It avoids `cn` so the login page can show it without loading the rest of the design system. */
export function Logo({ size = 34, label, className }: LogoProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={className ? `block shrink-0 ${className}` : "block shrink-0"}>
      <rect width="36" height="36" rx="10" fill="var(--logo)" />
      <path d={loop} fill="none" stroke="var(--on-logo)" strokeWidth={size <= 24 ? 3.4 : 2.4} strokeLinejoin="round" />
    </svg>
  );
}
