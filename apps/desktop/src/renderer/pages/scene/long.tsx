/** A line too long to draw at once: its beginning, and the whole of it when asked. */
import { useCallback, useState } from "react";

export const lineLimit = 2000;

export function useWhole<K>() {
  const [whole, setWhole] = useState<ReadonlySet<K>>(new Set());
  const show = useCallback((key: K) => setWhole(now => new Set(now).add(key)), []);
  return { isCut: (key: K, text: string) => text.length > lineLimit && !whole.has(key), show, whole };
}
/** Stays at the right edge of what is in sight, not at the far end of the line. */
export function Rest({ length, show }: { length: number; show(): void }) {
  return (
    <button type="button" onClick={show} className="sticky right-2 ml-2 flex-none select-none rounded-md border border-border bg-raised px-2 font-sans text-label leading-5">
      …看全行（{length.toLocaleString("zh-CN")} 字）
    </button>
  );
}
