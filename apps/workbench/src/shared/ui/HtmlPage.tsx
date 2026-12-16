// A ```html block in an agent's reply. Beside a reading column (the agent page) it is a card, as a document is (ChatReader, ReaderStates 6):
// its title, 它生成的报告 · size, and 在旁边打开 ›, or ✓ 在右边开着; the page itself is shown only in the column. Elsewhere it is the page it is
// (对话与确认 drawing, ChatDone): a frame with 预览 / 源码 and 放大. The preview
// is a sandbox="" iframe (no scripts, no forms, its own origin) with a Content-Security-Policy that allows no request, so it cannot go online,
// as the Mermaid diagrams are shown (MarkdownBody). Its height can be dragged; 放大 opens it in a dialog.
import { useId, useState } from "react";
import { sizeText, textKey, useReader } from "./readerContext";
import { pageTitle } from "./markdownContent";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Icon, Segmented, SegmentedItem, cn } from "@evoloop/ui";

const csp = "default-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'";

export function pageDocument(source: string): string {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width">${source}`;
}

export { pageTitle } from "./markdownContent";

export function HtmlPage({ source }: { source: string }) {
  const [view, setView] = useState<"preview" | "source">("preview");
  const [big, setBig] = useState(false);
  const panel = useId();
  const title = pageTitle(source);
  const doc = pageDocument(source);
  // Beside a conversation with a reading column the page opens there (在旁边打开), which is also how it is seen large: no 放大 of its own.
  const reader = useReader();
  const key = textKey("html", source);
  const showing = reader?.showing(key) ?? false;
  if (reader) return <div className="my-3" data-html-page="">
    <Button variant="row" onClick={() => reader.open({ kind: "html", key, title, source })} aria-label={`${title}：${showing ? "在右边开着" : "在旁边打开"}`}
      data-page-open={showing ? undefined : ""} data-showing={showing ? "" : undefined}
      className={cn("group/card flex items-center gap-3 rounded-lg border px-3.5 py-2.5 text-foreground no-underline transition-[border-color,background-color,box-shadow] duration-(--duration-fast)",
        showing ? "border-primary bg-accent/40 shadow-[inset_0_0_0_1px_var(--primary)]" : "border-border bg-raised hover:border-line-strong hover:bg-selected")}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary"><Icon name="code" size={16} /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-small font-semibold">{title}</span>
        <span className="truncate text-caption text-text-secondary">它生成的报告 · {sizeText(source)}</span>
      </span>
      {showing ? <span className="flex shrink-0 items-center gap-1 text-label text-done" data-page-showing=""><Icon name="check" size={14} />在右边开着</span>
        : <span className="flex shrink-0 items-center gap-0.5 text-label text-primary">在旁边打开<Icon name="chevron-right" size={14} className="transition-transform duration-(--duration-fast) group-hover/card:translate-x-0.5" /></span>}
    </Button>
  </div>;
  return <figure className="markdown-page my-3 min-w-0 overflow-hidden rounded-lg border border-border bg-raised" data-html-page="">
    <figcaption className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-2">
      <Icon name="code" size={14} className="shrink-0 text-primary" />
      <span className="min-w-0 truncate text-small font-semibold text-foreground">{title}</span>
      <Segmented role="tablist" aria-label="怎么看这一页" ground="card" className="ml-auto">
        <SegmentedItem role="tab" aria-controls={panel} selected={view === "preview"} className="px-2.5 text-label" onClick={() => setView("preview")}>预览</SegmentedItem>
        <SegmentedItem role="tab" aria-controls={panel} selected={view === "source"} className="px-2.5 text-label" onClick={() => setView("source")}>源码</SegmentedItem>
      </Segmented>
      <Button variant="link" className="text-label" onClick={() => setBig(true)}>放大<Icon name="arrow-up" size={12} className="rotate-45" /></Button>
    </figcaption>
    <div id={panel} role="tabpanel" aria-label={view === "preview" ? "预览" : "源码"}>
      {view === "preview"
        ? <div className="h-[360px] min-h-40 resize-y overflow-hidden bg-white" data-page-frame="">
          <iframe title={`网页预览：${title}`} sandbox="" referrerPolicy="no-referrer" srcDoc={doc} className="block size-full border-0" />
        </div>
        : <pre className="!my-0 max-h-[360px] overflow-auto whitespace-pre-wrap px-3 py-2 text-caption [overflow-wrap:anywhere]"><code>{source}</code></pre>}
    </div>
    <Dialog open={big} onOpenChange={setBig}>
      {/* Opened, the dialog itself takes the focus, not the page in it (its first focusable thing): focus inside the sandboxed frame would keep
          Escape and Tab from reaching the dialog. */}
      <DialogContent aria-describedby={`${panel}-big`} className={cn("flex h-[88dvh] w-[min(1200px,calc(100vw-32px))] flex-col gap-2")} onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription id={`${panel}-big`} className="sr-only">在沙盒里显示，不能联网，也不运行脚本。</DialogDescription>
        <iframe title={`网页预览（放大）：${title}`} sandbox="" referrerPolicy="no-referrer" srcDoc={doc} className="block min-h-0 w-full flex-1 rounded-md border border-border bg-white" />
      </DialogContent>
    </Dialog>
  </figure>;
}
