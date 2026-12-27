/** What is written about a picture: its size, and why it cannot be looked at. The service's own sentences are not shown. */

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface Unreadable {
  words: string;
  /** Asking once more can help. */
  again: boolean;
  /** A few words over a picture read before, when the newer one cannot be. Null: nothing, since it cannot be told whether it has changed. */
  short: string | null;
}

/**
 * `code` as the service or the main process gives it; `message`: only to tell apart what one code covers. `READ_ONLY` is ours: a service that
 * reads only reports a picture as a binary file.
 */
export function unreadable(code: string | null | undefined, message = ""): Unreadable {
  const said = (words: string, again: boolean, short: string | null = "新的没读到"): Unreadable => ({ words, again, short });
  switch (code) {
    case "TOO_LARGE": case "IMAGE_TOO_LARGE": return said("这张图超过 10 MB，这里看不了。", false, "新的超过 10 MB");
    case "MEDIA_REFUSED":
      if (message.includes("整个实例")) return said("服务里存图片的地方满了，新的图看不了。", false, "服务存的图满了");
      if (message.includes("Session")) return said("这个会话存的图满了（256 MB），新的图看不了。", false, "会话存的图满了");
      if (message.includes("磁盘")) return said("服务那台电脑磁盘不够了，暂时看不了新的图。", true, "服务那台电脑磁盘不够了");
      return said("服务没能存下这张图，看不了。", true);
    case "READ_ONLY": return said("服务现在只读，看不了新的图。", true);
    // The head of the page says that the service cannot be reached.
    case "OFFLINE": case "UNREACHABLE": return said("现在连不上服务，看不了。", true, null);
    case "NOT_FOUND": return said("找不到这个文件。", true, "文件不在了");
    case "MEDIA_UNAVAILABLE": return said("这张图不在服务里，看不了。", false);
    case "MEDIA_NOT_STORED": return said("这张图没有存下来。", false);
    case "NOT_AN_IMAGE": return said("这个文件不是能显示的图片。", false);
    case "FORBIDDEN": return said("没有权限看这张图。", false, "没有权限看新的");
    default: return said("这张图现在看不了。", true);
  }
}
