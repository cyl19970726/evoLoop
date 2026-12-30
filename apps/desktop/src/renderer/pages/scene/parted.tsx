/**
 * The line between a conversation and the right side beside it (canvas board 136). Where it was dragged to is one, for a session's page and an
 * agent's. Where there are not the two side by side, or the right one fills the page, there is no line.
 */
import { useRef } from "react";
import { Divider } from "../../shell/Divider";
import { paneLeast, useWidths } from "../../shell/widths";

/** `column` and `style` go on the conversation's column; `line` goes right after it. */
export function useParted(parted: boolean) {
  const [widths, setWidths, saveWidths] = useWidths(), column = useRef<HTMLDivElement>(null);
  const room = () => column.current!.parentElement!.clientWidth;
  return {
    column,
    style: parted && widths.chat !== null ? { width: `min(${widths.chat}px, calc(100% - ${paneLeast}px))` } : undefined,
    line: parted ? <Divider label="拖对话和右边的宽窄" clear measure={() => column.current!.offsetWidth} range={() => [paneLeast, room() - paneLeast]} words={at => `对话 ${at}　右边 ${room() - at}`}
      onMove={at => setWidths({ chat: at })} onDone={saveWidths} onReset={() => { setWidths({ chat: null }); saveWidths(); }} /> : null,
  };
}
