import { useEffect, useState } from "react";
import reportHeightScript from "./report-frame-height.js?url&no-inline";
import type { DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import { Button, Notice } from "@evoloop/ui";
import { errorText, request } from "../api";
import { MarkdownBody } from "./MarkdownBody";
import { legacyWorkbenchRoute } from "./legacyWorkbenchLink";
import { imagePreview } from "./imagePreview";
import { readingSource } from "./readingProse";

export interface AvailableOriginal {
  status: "available"; revision: DocumentPayloadRevision; body: string;
  assets: Array<{ path: string; mediaType: string; base64: string }>;
}
interface UnavailableOriginal { status: "unavailable"; revision: DocumentPayloadRevision; reason: string }
export type Original = AvailableOriginal | UnavailableOriginal;
const path = (value: string) => encodeURIComponent(value);
/** Where one fixed revision's original and its registered assets are read. */
export const originalPath = (p: string, d: string, r: string) =>
  `/api/projects/${path(p)}/documents/${path(d)}/revisions/${path(r)}/original`;

export function bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const result = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) result[i] = binary.charCodeAt(i);
  return result;
}
export function blobBytes(base64: string): ArrayBuffer {
  const source = bytes(base64);
  const copy = new Uint8Array(source.length);
  copy.set(source);
  return copy.buffer;
}

function resolveAsset(raw: string, entrypoint: string | null): string | null {
  const clean = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!clean || clean.startsWith("/") || clean.startsWith("#") || clean.includes("\\") ||
    /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("//")) return null;
  let withoutFragment: string;
  try { withoutFragment = decodeURIComponent(clean.split(/[?#]/, 1)[0] ?? ""); }
  catch { return null; }
  if (!withoutFragment || withoutFragment.startsWith("/") || withoutFragment.includes("\\")) return null;
  const baseParts = entrypoint?.split("/").slice(0, -1) ?? [];
  for (const part of withoutFragment.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!baseParts.length) return null; baseParts.pop(); }
    else baseParts.push(part);
  }
  return baseParts.join("/");
}

export interface InternalLink { href: string; label: string }
/**
 * The static copy shown in a sandboxed iframe: scripts, forms, embedded pages, redirects and outside resources are
 * removed, registered asset paths become data URLs, and a restrictive CSP is added. The original is never changed.
 */
export function staticHtml(original: AvailableOriginal, heightChannel?: string): { html: string; urls: string[]; internalLinks: InternalLink[] } {
  const urls: string[] = [];
  const registered = new Map<string, string>();
  const assets = new Map(original.assets.map(asset=>[asset.path,asset]));
  for (const asset of original.assets) registered.set(asset.path, `data:${asset.mediaType};base64,${asset.base64}`);
  const inlineImage = (value: string): string | null => {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i.exec(value.trim().replace(/^['"]|['"]$/g, ""));
    if (!match) return null;
    const image = imagePreview(match[1]!, match[2]!);
    return image ? `data:${image.mediaType};base64,${match[2]}` : null;
  };
  const rewrite = (value: string) => inlineImage(value) ?? registered.get(resolveAsset(value, original.revision.entrypoint) ?? "") ?? "";
  const css = (value: string, relativeTo = original.revision.entrypoint) => value.replace(/url\(\s*([^)]*)\s*\)/gi, (_match, address: string) => {
    const url = inlineImage(address) ?? registered.get(resolveAsset(address, relativeTo) ?? "");
    return url ? `url("${url}")` : "url(about:blank)";
  }).replace(/@import\b[^;]*;?/gi, "");
  const cssBases = new Map<Element,string | null>();
  const template = document.createElement("template");
  template.innerHTML = original.body;
  template.content.querySelectorAll("script,iframe,frame,object,embed,form,base,meta,link[rel=preload],link[rel=modulepreload]")
    .forEach(element => element.remove());
  const internalLinks: InternalLink[] = [];
  const seenLinks = new Set<string>();
  for (const anchor of template.content.querySelectorAll("a[href]")) {
    const href = legacyWorkbenchRoute(anchor.getAttribute("href") ?? "", original.revision.projectId);
    if (!href || seenLinks.has(href)) continue;
    seenLinks.add(href);
    internalLinks.push({ href, label: anchor.textContent?.trim().replace(/\s+/g, " ").slice(0, 100) || `站内链接 ${internalLinks.length + 1}` });
  }
  template.content.querySelectorAll('link[rel="stylesheet"]').forEach(element => {
    const name = resolveAsset(element.getAttribute("href") ?? "", original.revision.entrypoint);
    const asset = name ? assets.get(name) : null;
    if (!asset || asset.mediaType !== "text/css") { element.remove(); return; }
    const style = document.createElement("style");
    style.textContent = new TextDecoder("utf-8", {fatal:true}).decode(bytes(asset.base64));
    cssBases.set(style, name);
    element.replaceWith(style);
  });
  template.content.querySelectorAll("*").forEach(element => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "integrity") element.removeAttribute(attribute.name);
      else if (name === "href" && attribute.value.startsWith("#")) {
        element.setAttribute("href", `about:srcdoc${attribute.value}`);
      } else if (["src", "href", "poster", "xlink:href"].includes(name)) {
        const url = rewrite(attribute.value);
        if (url) element.setAttribute(attribute.name, url);
        else element.removeAttribute(attribute.name);
      } else if (name === "srcset") element.removeAttribute(attribute.name);
      else if (name === "style") element.setAttribute(attribute.name, css(attribute.value));
    }
    if (element.tagName.toLowerCase() === "style") element.textContent = css(element.textContent ?? "", cssBases.get(element) ?? original.revision.entrypoint);
  });
  const scriptSource = heightChannel ? `'nonce-${heightChannel}'` : "'none'";
  const csp = `default-src 'none'; script-src ${scriptSource}; script-src-attr 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; img-src blob: data:; style-src 'unsafe-inline'; font-src data:; media-src data:`;
  // The opaque frame can run only this nonce-authorized measuring script. No author markup is given the nonce.
  const sizing = heightChannel ? `
    <style>
      html { overflow: clip !important; height: auto !important; min-height: 0 !important; }
      img, video { max-inline-size: 100% !important; }
    </style>
    <script defer nonce="${heightChannel}" src="${new URL(reportHeightScript, window.location.href).href}"></script>` : "";
  return { html: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">${sizing}</head><body>${template.innerHTML}</body></html>`, urls, internalLinks };
}

export function download(name: string, data: Blob): void {
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const reader = "flex min-w-0 flex-col gap-3 text-small text-foreground";
const note = "text-caption text-muted-foreground";
const disclosure = "w-fit cursor-pointer text-caption text-primary hover:underline";

/** One fixed revision's original read in place (the task page's revision comparison): HTML in a sandboxed frame. */
export function OriginalDocumentReader({ token, projectId, revisionId, documentId }: {
  token: string; projectId: string; revisionId: string; documentId: string;
}) {
  const [storedOriginal, setOriginal] = useState<Original | null>(null);
  const original = storedOriginal?.revision.projectId === projectId && storedOriginal.revision.documentId === documentId && storedOriginal.revision.id === revisionId ? storedOriginal : null;
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [prepared, setPrepared] = useState<{ revisionId: string; hash: string; html: string; internalLinks: InternalLink[] } | null>(null);
  const preview = original && prepared?.revisionId === original.revision.id && prepared.hash === original.revision.contentHash ? prepared : null;
  const [assetPreview, setAssetPreview] = useState<string | null>(null);
  const [assetError, setAssetError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setOriginal(null); setAssetPreview(null); setAssetError(null); setError("");
    request<Original>(token, originalPath(projectId, documentId, revisionId), 30000)
      .then(result => {
        if (result.revision.projectId !== projectId || result.revision.documentId !== documentId || result.revision.id !== revisionId)
          throw new Error("原件响应与所选项目、文档及固定修订不符。");
        if (active) setOriginal(result);
      })
      .catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [token, projectId, documentId, revisionId, refresh]);
  useEffect(() => {
    if (original?.status !== "available" || original.revision.format !== "html") { setPrepared(null); return; }
    try {
      const rendered = staticHtml(original);
      setPrepared({ revisionId: original.revision.id, hash: original.revision.contentHash, html: rendered.html, internalLinks: rendered.internalLinks });
      return () => rendered.urls.forEach(URL.revokeObjectURL);
    } catch { setError("配套资源无法安全构造预览。"); return; }
  }, [original]);
  const retry = <Button size="compact" className="self-start" onClick={() => setRefresh(v => v + 1)}>{error ? "重试读取" : "重新核对"}</Button>;
  if (error) return <section className={reader}><Notice tone="error">原件读取失败：{error}</Notice>{retry}</section>;
  if (!original) return <section className={reader}><p role="status" className={note}>正在核对原件及其资源…</p></section>;
  if (original.status === "unavailable") return <section className={reader}><h3 className="text-label font-semibold">原件暂不可完整读取</h3>
    <p role="alert" className="text-small text-text-secondary">资源不可用或未通过校验（{original.reason}）。请检查存储与登记状态。</p>
    {retry}</section>;
  const mime = original.revision.mediaType;
  const integrity = <div className="mt-1 flex flex-col gap-0.5 [overflow-wrap:anywhere]"><p>固定修订 <code>{original.revision.id}</code></p><p>SHA-256 <code>{original.revision.contentHash}</code></p></div>;
  const raw = <details><summary className={disclosure}>查看完整原文</summary><pre className={`mt-2 max-h-96 ${readingSource}`}>{original.body}</pre></details>;
  // The asset list sits in the task page's revision comparison. A preview takes the row's full width, scrolls inside
  // its own height limit and wraps long lines instead of widening the page.
  const assets = original.assets.length > 0 && <div><h3 className="text-label font-semibold">配套资源 · {original.assets.length} 项</h3><ul className="m-0 list-none p-0">{original.assets.map(asset => { const image = imagePreview(asset.mediaType, asset.base64); return <li key={asset.path}
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border py-4">
      <span className="min-w-0 text-small [overflow-wrap:anywhere]">{asset.path}<small className="mt-1 block text-caption text-muted-foreground [overflow-wrap:anywhere]">{asset.mediaType} · SHA-256 <code>{original.revision.assetsManifest.find(item=>item.path===asset.path)?.contentHash}</code></small></span>
      <span className="flex gap-1"><Button size="compact" variant="ghost" onClick={() => { setAssetError(null); setAssetPreview(value => value === asset.path ? null : asset.path); }}
        aria-expanded={assetPreview === asset.path}>{assetPreview === asset.path ? "收起预览" : "预览"}</Button>
      <Button size="compact" variant="ghost" onClick={() => download(asset.path.split("/").at(-1) ?? "resource",
        new Blob([blobBytes(asset.base64)], { type: asset.mediaType }))}>下载</Button></span>
      {assetPreview === asset.path && <div data-asset-preview="" className="max-h-[440px] min-w-0 shrink-0 grow basis-full overflow-auto rounded-md border border-border bg-muted p-3 text-small">
        {image && assetError !== asset.path ? <>{image.mismatch && <p>资源声明为 {asset.mediaType}，图片字节识别为 {image.mediaType}。预览按图片解码，下载保留原字节。</p>}<img alt={`资源 ${asset.path} 的静态预览`} src={`data:${image.mediaType};base64,${asset.base64}`} onError={() => setAssetError(asset.path)} className="h-auto max-w-full" /></>
          : asset.mediaType === "text/css" ? <pre className="m-0 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]">{new TextDecoder().decode(bytes(asset.base64))}</pre>
          : <p>{assetError === asset.path ? "图片未能解码，请下载原件核对。" : "此资源格式暂不支持页面预览，可下载原件查看。"}</p>}
      </div>}
    </li>; })}</ul></div>;
  return <section className={reader}><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-label font-semibold">完整原件</h2>
    <Button size="compact" onClick={() => download(original.revision.originalName,
      new Blob([original.body], { type: `${mime};charset=utf-8` }))}>下载原件</Button></div>
    <details className="text-caption text-text-secondary"><summary className="w-fit cursor-pointer">原件标识与校验</summary>{integrity}</details>
    {original.revision.format === "html" ? <><p className={note}>静态隔离预览，脚本未运行。下方保留完整 HTML 原文。</p>
      {preview?.internalLinks.length ? <details className="rounded-md border border-border bg-raised"><summary className="cursor-pointer px-3 py-1.5 text-label font-medium text-text-secondary">报告中的站内链接 · {preview.internalLinks.length}</summary>
        <div className="border-t border-border px-3 py-2"><p className={note}>打开后可用浏览器返回此报告。</p>
          <ul className="mt-1 flex flex-col gap-1">{preview.internalLinks.map(link => <li key={link.href}><a href={link.href} className="text-label text-primary hover:underline [overflow-wrap:anywhere]">{link.label}</a></li>)}</ul></div>
      </details> : null}
      {preview ? <iframe key={`${revisionId}:${original.revision.contentHash}`} title="HTML 静态隔离预览" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html}
        className="block min-h-[420px] w-full rounded-lg border border-border bg-raised" /> : <p role="status" className={note}>正在准备此固定修订的隔离预览…</p>}</>
      : <MarkdownBody source={original.body} identity={original.revision.id} projectId={projectId} topHeading={3} />}
    {raw}{assets}
  </section>;
}
