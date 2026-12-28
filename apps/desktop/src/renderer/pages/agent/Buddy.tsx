/**
 * 环环: the mark, on legs. It says how the agent is with one look: at the bottom of a conversation, and in place of the dot on the card of a stop.
 * One at a time on a page, and the only thing there that moves, but for the mark where an answer is being written. A picture only: what it stands for is said by the words beside it.
 * Drawn on a 64 grid; what it waves and what it leaves behind reach past the edge, so nothing around it may cut it off.
 */
import { useId, type CSSProperties } from "react";

export type Mood = "think" | "work" | "wait" | "rest" | "stop";

const body = "M32 9C46.5 9 55 18.6 55 32.2 55 45.4 46.8 53 32 53S9 45.4 9 32.2C9 18.6 17.5 9 32 9Z";
const visor = "M22 21.5c5 0 7.4 3.6 10 3.6s5-3.6 10-3.6c5.2 0 9 3.9 9 9.2s-3.8 9.2-9 9.2c-5 0-7.4-3.6-10-3.6s-5 3.6-10 3.6c-5.2 0-9-3.9-9-9.2s3.8-9.2 9-9.2Z";
const later = (seconds: number): CSSProperties => ({ animationDelay: `${seconds}s` });

const Eyes = () => <>
  {[22.6, 41.4].map(x => <circle key={x} cx={x} cy="30.7" r="4" fill="var(--logo-eye)" />)}
  {[24, 42.8].map(x => <circle key={x} cx={x} cy="29.2" r="1.3" fill="var(--on-logo)" />)}
</>;
const Leg = ({ x, to = 7, move }: { x: number; to?: number; move?: string }) =>
  <path d={`M${x} 51v${to}`} stroke={to === 7 ? "var(--buddy)" : "var(--buddy-off)"} strokeWidth="5.6" className={move} />;

/** `mark`: whose stop it was: one's own is yellow, a failure red. `still`: resting since before anybody looked, so it does not breathe. */
export function Buddy({ mood, mark = "red", still = false }: { mood: Mood; mark?: "red" | "amber"; still?: boolean }) {
  // A name of its own for the shading: `url(#…)` finds the first of that name on the page, and does not take every character an id may have.
  const shade = `buddy${useId().replace(/[^A-Za-z0-9]/g, "")}`, fill = `url(#${shade})`, off = mood === "stop";
  const whole = <><path d={body} fill={fill} /><path d={visor} fill="var(--on-logo)" /></>;
  return (
    <svg width="28" height="28" viewBox="0 0 64 64" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-mood={mood} className={`buddy flex-none ${still ? "buddy-still" : ""}`}>
      <defs><linearGradient id={shade} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={off ? "var(--buddy-off-top)" : "var(--logo-top)"} /><stop offset="1" stopColor={off ? "var(--buddy-off)" : "var(--buddy)"} />
      </linearGradient></defs>
      {mood === "think" && <>
        <Leg x={24} /><Leg x={40} />{whole}
        <g className="buddy-look"><Eyes /></g>
        {[46, 52, 58].map((x, index) => <circle key={x} cx={x} cy="6" r="2" fill="var(--logo-top)" className="buddy-dot" style={later(index * 0.18)} />)}
      </>}
      {mood === "work" && <>
        {["M-1 24h6", "M1 35h6", "M3 46h6"].map((d, index) => <path key={d} d={d} stroke="var(--logo-top)" strokeWidth="2.4" className="buddy-dash" style={later(index * 0.2)} />)}
        <Leg x={24} move="buddy-leg-left" /><Leg x={40} move="buddy-leg-right" />
        <g className="buddy-bob"><g transform="rotate(7 32 32)">{whole}<g transform="translate(2.6 .3)"><Eyes /></g></g></g>
      </>}
      {mood === "wait" && <>
        <Leg x={24} /><Leg x={40} />
        <g className="buddy-wave"><path d="M52 34l8-13" stroke="var(--buddy)" strokeWidth="5.6" /><circle cx="61" cy="18.5" r="4.6" fill="var(--warning)" /></g>
        {whole}
        <g className="buddy-blink"><Eyes /></g>
      </>}
      {mood === "rest" && <>
        <g className="buddy-breathe"><g transform="translate(0 5)">
          <path d={body} fill={fill} /><path d="M16.5 31.5q5.7 4.6 11.4 0M36.1 31.5q5.7 4.6 11.4 0" stroke="var(--on-logo)" strokeWidth="3" />
        </g></g>
        {["M51 14h4l-4 4.6h4", "M56 8h5l-5 5.6h5"].map((d, index) => <path key={d} d={d} stroke="var(--logo-top)" strokeWidth="1.7" className="buddy-doze" style={later(index * 0.7)} />)}
      </>}
      {mood === "stop" && <>
        <Leg x={24} to={4} /><Leg x={40} to={4} />
        <g transform="translate(0 3)"><path d={body} fill={fill} /><path d="M17 31h10.5M36.5 31H47" stroke="var(--on-logo)" strokeWidth="3.2" /></g>
        <circle cx="53" cy="13" r="4.6" fill={mark === "red" ? "var(--danger)" : "var(--warning)"} />
      </>}
    </svg>
  );
}
