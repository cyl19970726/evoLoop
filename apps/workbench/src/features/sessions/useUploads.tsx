// Pictures and files the reader gives the agent (canvas ChatImages 5, ChatSend 8): pasted, dropped or picked, each shows at once as a chip with
// its thumbnail and goes up straight away with its progress beside it; one that did not go up stays in place with the reason and 重传. They are
// sent with the next message as attachments of a direct input (an ordinary queued message carries only words).
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Paperclip, RotateCw, TriangleAlert, X } from "lucide-react";
import { MEDIA_LIMITS } from "@evoloop/contracts/session-media";
import { IconButton, cn } from "@evoloop/ui";
import { byteText, uploadAttachment } from "./chatMediaClient";
import { fileLabel } from "./fileGuard";

export interface Upload {
  id: string; name: string; kind: "image" | "file"; size: number;
  /** A local address of the picture itself (images only), for the chip and the bubble. */
  preview: string | null;
  state: "uploading" | "ready" | "failed"; share: number; mediaId: string | null; error: string | null;
  file: File | null;
}

const imageTypes = new Set<string>(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const nameOf = (file: File) => {
  const label = fileLabel(file);
  return label === "剪贴板里的图片" ? `截图 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).replaceAll(":", ".")}.${file.type.split("/")[1] ?? "png"}` : label;
};

export function useUploads(projectId: string, sessionId: string | null) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const aborts = useRef(new Map<string, AbortController>());
  // How many are held right now, ahead of the next render: two quick pastes must not pass the limit together.
  const held = useRef(0);
  held.current = Math.max(held.current, uploads.length);
  // Every local preview made here; they are let go when the item is removed, or when the page leaves (the sent bubbles use them until then).
  const previews = useRef(new Set<string>());
  const patch = (id: string, next: Partial<Upload>) => setUploads(old => old.map(item => item.id === id ? { ...item, ...next } : item));
  const start = (item: Upload) => {
    if (!sessionId || !item.file) return;
    const control = new AbortController();
    aborts.current.set(item.id, control);
    patch(item.id, { state: "uploading", share: 0, error: null });
    uploadAttachment(projectId, sessionId, item.file, item.name, share => patch(item.id, { share }), control.signal)
      .then(record => patch(item.id, { state: "ready", share: 1, mediaId: record.id }),
        (cause: Error) => { if (cause.name !== "AbortError") patch(item.id, { state: "failed", error: cause.message || "没传上" }); })
      .finally(() => aborts.current.delete(item.id));
  };
  /** Takes files in; says which were left out (too many, too big) in one sentence, or null. */
  const add = (files: readonly File[]): string | null => {
    if (!sessionId) return null;
    const room = MEDIA_LIMITS.attachmentsPerInput - held.current;
    const taken = files.slice(0, Math.max(0, room));
    const fresh: Upload[] = [];
    const big: string[] = [];
    for (const file of taken) {
      const kind = imageTypes.has(file.type) ? "image" as const : "file" as const;
      const limit = kind === "image" ? MEDIA_LIMITS.imageBytes : MEDIA_LIMITS.fileBytes;
      if (file.size > limit) { big.push(`${fileLabel(file)}（${byteText(file.size)}，${kind === "image" ? "图片" : "文件"}最多 ${byteText(limit)}）`); continue; }
      fresh.push({ id: `upload:${crypto.randomUUID()}`, name: nameOf(file), kind, size: file.size, preview: kind === "image" ? keep(URL.createObjectURL(file)) : null,
        state: "uploading", share: 0, mediaId: null, error: null, file });
    }
    held.current += fresh.length;
    setUploads(old => [...old, ...fresh]);
    fresh.forEach(start);
    const over = files.length - taken.length;
    return [big.length ? `${big.join("、")}太大，没有加上` : "", over > 0 ? `一条消息最多带 ${MEDIA_LIMITS.attachmentsPerInput} 个，多出的 ${over} 个没有加上` : ""].filter(Boolean).join("；") || null;
  };
  const keep = (url: string) => { previews.current.add(url); return url; };
  const remove = (id: string) => {
    aborts.current.get(id)?.abort();
    const gone = uploads.find(item => item.id === id)?.preview;
    if (gone) { URL.revokeObjectURL(gone); previews.current.delete(gone); }
    held.current = Math.max(0, held.current - 1);
    setUploads(old => old.filter(item => item.id !== id));
  };
  const retry = (id: string) => { const item = uploads.find(entry => entry.id === id); if (item) start(item); };
  /** The message took them: the chips go (their previews stay alive for the bubble). */
  const take = () => { const taken = uploads; held.current = 0; setUploads([]); return taken; };
  /** 改一改 on a bubble that carried them: they come back as they were. */
  const restore = (items: readonly Upload[]) => { held.current += items.length; setUploads(old => [...old, ...items.filter(item => !old.some(entry => entry.id === item.id))]); };
  useEffect(() => () => {
    for (const control of aborts.current.values()) control.abort();
    for (const url of previews.current) URL.revokeObjectURL(url);
  }, []);
  const ready = uploads.filter(item => item.state === "ready" && item.mediaId);
  return {
    uploads, add, remove, retry, take, restore,
    ids: ready.map(item => item.mediaId!),
    /** Why the message cannot go yet because of them, or null. */
    holdReason: uploads.some(item => item.state === "uploading") ? "图和文件还在传，传完就能发" : uploads.some(item => item.state === "failed") ? "有一个没传上：重传，或者去掉它" : null,
  };
}

/** The chips above the box. */
export function UploadChips({ uploads, onRemove, onRetry }: { uploads: readonly Upload[]; onRemove(id: string): void; onRetry(id: string): void }) {
  if (!uploads.length) return null;
  return <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="要一起发的图和文件" data-upload-chips="">
    {uploads.map(item => <li key={item.id} data-upload={item.state}
      className={cn("relative flex min-w-0 max-w-full items-center gap-2.5 overflow-hidden rounded-lg border bg-raised py-1.5 pl-1.5 pr-1 animate-in fade-in-0 zoom-in-95 duration-(--duration-fast) motion-reduce:animate-none",
        item.state === "failed" ? "max-w-[min(100%,28rem)] border-destructive/60" : "max-w-72 border-border")}>
      {item.preview ? <img src={item.preview} alt="" className="size-10 shrink-0 rounded-md object-cover" />
        : <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-field text-text-secondary"><Paperclip size={16} aria-hidden="true" /></span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label text-foreground" title={item.name}>{item.name}</span>
        {/* Why it failed is read in full, at reading size, wrapping (review #763 item 2); the progress and size are caption-size figures. */}
        {item.state === "failed" ? <span className="flex items-start gap-1 text-small text-destructive [overflow-wrap:anywhere]" role="alert"><TriangleAlert size={14} aria-hidden="true" className="mt-[3px] shrink-0" />{item.error}</span>
          : <span className="flex items-center gap-1 truncate text-caption text-text-secondary">
          {item.state === "uploading" ? <><LoaderCircle size={12} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />正在上传 {Math.round(item.share * 100)}%</>
            : <span className="tabular-nums">{byteText(item.size)}</span>}
        </span>}
      </span>
      {item.state === "failed" && <IconButton label={`重传 ${item.name}`} compact icon={<RotateCw aria-hidden="true" />} onClick={() => onRetry(item.id)} data-upload-retry="" />}
      <IconButton label={`去掉 ${item.name}`} compact icon={<X aria-hidden="true" />} onClick={() => onRemove(item.id)} />
      {item.state === "uploading" && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-primary transition-[width] duration-(--duration-fast)" style={{ width: `${Math.max(4, item.share * 100)}%` }} />}
    </li>)}
  </ul>;
}

/** The hidden picker the paperclip opens. */
export function pickFiles(onPick: (files: File[]) => void) {
  const input = document.createElement("input");
  input.type = "file"; input.multiple = true;
  input.onchange = () => { onPick([...(input.files ?? [])]); input.remove(); };
  input.click();
}
