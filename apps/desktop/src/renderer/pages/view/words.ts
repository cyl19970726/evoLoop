/** What is written about a picture: its size, and why it cannot be looked at. The service's own sentences are not shown. */

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface Unreadable { words: string; /** Asking once more can help. */ again: boolean }

/**
 * `code` as the service or the main process gives it; `message`: only to tell apart what one code covers. `READ_ONLY` is ours: a service that
 * reads only reports a picture as a binary file.
 */
export function unreadable(code: string | null | undefined, message = ""): Unreadable {
  switch (code) {
    case "TOO_LARGE": case "IMAGE_TOO_LARGE": return { words: "这张图超过 10 MB，这里看不了。", again: false };
    case "MEDIA_REFUSED":
      if (message.includes("整个实例")) return { words: "服务里存图片的地方满了，新的图看不了。", again: false };
      if (message.includes("Session")) return { words: "这个会话存的图满了（256 MB），新的图看不了。", again: false };
      if (message.includes("磁盘")) return { words: "服务那台电脑磁盘不够了，暂时看不了新的图。", again: true };
      return { words: "服务没能存下这张图，看不了。", again: true };
    case "READ_ONLY": return { words: "服务现在只读，看不了新的图。", again: true };
    case "OFFLINE": case "UNREACHABLE": return { words: "现在连不上服务，看不了。", again: true };
    case "NOT_FOUND": return { words: "找不到这个文件。", again: true };
    case "MEDIA_UNAVAILABLE": return { words: "这张图不在服务里，看不了。", again: false };
    case "MEDIA_NOT_STORED": return { words: "这张图没有存下来。", again: false };
    case "NOT_AN_IMAGE": return { words: "这个文件不是能显示的图片。", again: false };
    case "FORBIDDEN": return { words: "没有权限看这张图。", again: false };
    default: return { words: "这张图现在看不了。", again: true };
  }
}
