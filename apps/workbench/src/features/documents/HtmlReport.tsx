// The fixed report is drawn in an opaque sandbox and sized to its content so the page handles reading scroll.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, ErrorState, LoadingState, UnknownState } from "@evoloop/ui";
import type { DocumentRevision } from "@evoloop/contracts";
import { errorText } from "../../shared/api";
import { imagePreview } from "../../shared/ui/imagePreview";
import { blobBytes, bytes, download, staticHtml, type AvailableOriginal } from "../../shared/ui/OriginalDocumentReader";
import type { useOriginal } from "./useOriginal";

type OriginalQuery = ReturnType<typeof useOriginal>;

export function usePreparedHtml(original: AvailableOriginal | null, fullPage = false) {
  return useMemo(() => {
    if (!original) return null;
    const channel = fullPage ? Array.from(crypto.getRandomValues(new Uint8Array(18)),
      byte => byte.toString(16).padStart(2, "0")).join("") : undefined;
    try { return { ...staticHtml(original, channel), channel, failed: false }; }
    catch { return { html: "", urls: [], internalLinks: [], channel, failed: true }; }
  }, [original, fullPage]);
}

export function HtmlReport({ query, prepared }: { query: OriginalQuery; prepared: ReturnType<typeof usePreparedHtml> }) {
  if (prepared?.failed) return <ErrorState title="不能安全地构造预览" happened="配套资源没有通过预览前的检查。"
    next="可以在版本与来源里查看 HTML 原文或下载原件。" />;
  if (prepared?.channel) return <FullPageFrame key={prepared.channel} html={prepared.html} channel={prepared.channel} />;
  if (query.data?.status === "unavailable") return <UnknownState title="原件暂时不能完整读取" lastKnown="这一版已登记原件和资源清单"
    reason={`资源不可用或没有通过校验（${query.data.reason}）`} howToCheck="检查存储与登记状态后重新核对。"
    action={<Button size="compact" onClick={() => void query.refetch()}>重新核对</Button>} />;
  if (query.isError) return <ErrorState title="原件没有读回" happened={`${errorText(query.error)}。`} next="可以重试；正文要从固定原件读出，不用摘要代替。"
    action={<Button size="compact" onClick={() => void query.refetch()}>重试读取</Button>} />;
  return <div className="py-4"><LoadingState lines={6} label="正在读取原件及其资源" /></div>;
}

function FullPageFrame({ html, channel }: { html: string; channel: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>();
  // An anchor below the frame's last measured height: the report has just grown (a reflow after the page or a side column changed width)
  // and its new height is on the way. It is never dropped: the page moves as far as the frame reaches now, and to the anchor itself once
  // the frame is that tall, if that is within a moment (a later resize never moves a page the reader has moved on from).
  const pending = useRef<{ offset: number; at: number } | null>(null);
  const toAnchor = (element: HTMLIFrameElement, offset: number) =>
    window.scrollBy(0, element.getBoundingClientRect().top + Math.min(offset, element.clientHeight) - window.innerHeight / 4);
  useLayoutEffect(() => {
    const element = frame.current, waiting = pending.current;
    if (!element || !waiting) return;
    if (performance.now() - waiting.at > 2000) { pending.current = null; return; }
    if (waiting.offset > element.clientHeight) return;
    pending.current = null;
    toAnchor(element, waiting.offset);
  }, [height]);
  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      const element = frame.current;
      if (!element || event.source !== element.contentWindow || event.origin !== "null") return;
      const data = event.data;
      if (data?.channel !== channel) return;
      if (data.type === "evoloop-report-height" && Number.isFinite(data.height) && data.height >= 0) {
        // Stay within the browser's maximum layout dimension.
        setHeight(Math.min(data.height, 16_000_000));
      }
      // The offset is the frame's own word: only a place inside the frame is taken, so the page never moves past the report.
      if (data.type === "evoloop-report-anchor" && Number.isFinite(data.offset) && data.offset >= 0 && data.offset <= 16_000_000) {
        pending.current = data.offset > element.clientHeight ? { offset: data.offset, at: performance.now() } : null;
        toAnchor(element, data.offset);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [channel]);
  return <iframe ref={frame} title="HTML 报告（静态隔离预览）" sandbox="allow-scripts" referrerPolicy="no-referrer"
    srcDoc={html} data-report-frame="" data-report-measured={height !== undefined}
    style={{ height: height ?? 150 }} className="box-content block w-full rounded-lg bg-raised ring-1 ring-border" />;
}

export function DocumentOriginal({ revision, query }: { revision: DocumentRevision; query: OriginalQuery }) {
  const available = query.data?.status === "available" ? query.data : null;
  const body = available?.body ?? revision.body;
  const html = revision.format === "html";
  return <div className="flex min-w-0 flex-col gap-3 [overflow-wrap:anywhere]">
    <p className="text-caption text-muted-foreground" title="报告按静态副本显示，原件脚本不会运行。这里保存的是这一版的完整 HTML 原文和资源。">{revision.originalName}</p>
    {body === null
      ? <p className="text-caption text-muted-foreground">{query.isPending && !query.isError ? "正在读取原件…" : "这份原件目前不可用。"}</p>
      : <>
        <Button size="compact" className="self-start" onClick={() => download(revision.originalName,
          new Blob([body], { type: `${revision.mediaType};charset=utf-8` }))}>下载原件</Button>
        {html && <details><summary className="cursor-pointer text-label text-foreground">查看 HTML 原文</summary>
          <pre className="mt-2 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-caption [overflow-wrap:anywhere]">{body}</pre></details>}
        {available && available.assets.length > 0 && <Assets original={available} />}
      </>}
  </div>;
}

function Assets({ original }: { original: AvailableOriginal }) {
  return <section aria-label="配套资源"><h3 className="text-label font-semibold">配套资源 · {original.assets.length} 项</h3>
    <ul className="mt-1 flex flex-col">{original.assets.map(asset => {
      const image = imagePreview(asset.mediaType, asset.base64);
      const hash = original.revision.assetsManifest.find(item => item.path === asset.path)?.contentHash;
      return <li key={asset.path} className="flex flex-col gap-1.5 border-t border-border py-2 first:border-t-0">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 text-label [overflow-wrap:anywhere]">{asset.path}
            <span className="block text-caption text-muted-foreground">{asset.mediaType}{hash && <> · SHA-256 <code className="font-mono">{hash}</code></>}</span></span>
          <Button size="compact" variant="ghost" onClick={() => download(asset.path.split("/").at(-1) ?? "resource", new Blob([blobBytes(asset.base64)], { type: asset.mediaType }))}>下载</Button>
        </span>
        {image ? <details><summary className="cursor-pointer text-caption text-muted-foreground">预览</summary>
          {image.mismatch && <p className="text-small text-text-secondary">资源声明为 {asset.mediaType}，图片字节识别为 {image.mediaType}。预览按图片解码，下载保留原字节。</p>}
          <img alt={`资源 ${asset.path} 的静态预览`} src={`data:${image.mediaType};base64,${asset.base64}`} className="mt-1 max-h-[320px] w-auto" /></details>
          : asset.mediaType === "text/css" ? <details><summary className="cursor-pointer text-caption text-muted-foreground">预览</summary>
            <pre className="mt-1 max-h-[240px] overflow-auto whitespace-pre-wrap font-mono text-caption">{new TextDecoder().decode(bytes(asset.base64))}</pre></details>
          : null}
      </li>;
    })}</ul>
  </section>;
}
