// Runs a hook, or a component that only uses state, refs and effects, outside a renderer (no DOM, no browser), and reads the elements it returns.
import * as React from "react";

/**
 * Runs a hook outside a renderer: state and refs live in slots across renders, every update is applied at the next
 * render, and an effect runs right after the render whose dependencies changed.
 */
export function hookRunner<P, R>(hook: (props: P) => R) {
  const slots: unknown[] = [];
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } })
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  return (props: P): R => {
    let index = 0;
    const effects: Array<() => void> = [];
    const dispatcher = {
      useState(initial: unknown) {
        const at = index++;
        if (!(at in slots)) slots[at] = typeof initial === "function" ? (initial as () => unknown)() : initial;
        const set = (next: unknown) => { slots[at] = typeof next === "function" ? (next as (value: unknown) => unknown)(slots[at]) : next; };
        return [slots[at], set];
      },
      useRef(initial: unknown) {
        const at = index++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect(effect: () => void, deps?: unknown[]) {
        const at = index++;
        const before = slots[at] as unknown[] | undefined;
        if (!before || !deps || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))) effects.push(effect);
        slots[at] = deps;
      },
    };
    const previous = internals.H;
    internals.H = dispatcher;
    let result: R;
    try { result = hook(props); } finally { internals.H = previous; }
    for (const effect of effects) effect();
    return result;
  };
}

/** Every element of a returned tree, render-prop children and a notice's `action` included. Components are not entered: only what the caller itself wrote is seen. */
export function* elements(node: unknown): Generator<React.ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) { for (const child of node) yield* elements(child); return; }
  if (!React.isValidElement<Record<string, unknown>>(node)) return;
  yield node;
  const children = node.props.children;
  yield* elements(typeof children === "function" ? (children as (control: object) => unknown)({}) : children);
  yield* elements(node.props.action);
}

/** The words in a returned tree, joined in order. */
export function words(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(words).join("");
  if (!React.isValidElement<Record<string, unknown>>(node)) return "";
  const own = ["title", "message", "description"].map(key => typeof node.props[key] === "string" ? node.props[key] as string : "").join("");
  return own + words(node.props.children);
}

/**
 * Waits until `read` finds that something has happened, however long the work behind it takes (a digest runs off the event loop, so a fixed
 * number of turns is not enough on a busy machine). Fails after five seconds.
 */
export async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  for (const end = Date.now() + 5000; ;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error("it never happened");
    await new Promise(resolve => setImmediate(resolve));
  }
}
