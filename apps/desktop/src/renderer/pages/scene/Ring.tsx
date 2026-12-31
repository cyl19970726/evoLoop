/** The ring that says how something turned out (canvas board 146): done, going on, wrong, or not come to. */
import type { Mark } from "./pr-checks";

const looks: Record<NonNullable<Mark> | "none", string> = { done: "text-(--role-green)", now: "text-running", red: "text-destructive", yours: "text-warning", none: "text-line-strong" };
/** The ring of 18, or of 16 in a list, drawn whole with what is in it. */
export function Ring({ mark, label, size = 18 }: { mark: Mark; label?: string; size?: 16 | 18 }) {
  return (
    <svg viewBox="0 0 18 18" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={`flex-none ${looks[mark ?? "none"]}`}
      {...label ? { role: "img", "aria-label": label } : { "aria-hidden": true }}>
      <circle cx="9" cy="9" r="8.25" fill={mark === "red" ? "currentColor" : "none"} />
      {mark === "done" && <path d="M5.75 9.25 8 11.5l4.25-4.75" />}
      {mark === "red" && <path d="m6.5 6.5 5 5m0-5-5 5" className="stroke-background" />}
      {(mark === "now" || mark === "yours") && <circle cx="9" cy="9" r="3.5" fill="currentColor" stroke="none" />}
    </svg>
  );
}
