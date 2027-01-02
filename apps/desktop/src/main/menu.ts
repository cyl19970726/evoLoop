import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, type WebContents } from "electron";
import { channels } from "../shared/channels";

/** The menu bar. The system's own actions keep their usual keys; closing the window only hides it, 退出 is what ends the application. */
export function menu(rememberPreviewFocus: (contents: WebContents) => number | undefined): Menu {
  const line: MenuItemConstructorOptions = { type: "separator" }, name = app.name;
  return Menu.buildFromTemplate([
    { label: name, submenu: [{ role: "about", label: `关于 ${name}` }, line, { role: "hide", label: `隐藏 ${name}` }, { role: "hideOthers", label: "隐藏其他" }, { role: "unhide", label: "全部显示" }, line, { role: "quit", label: `退出 ${name}` }] },
    { label: "编辑", submenu: [{ role: "undo", label: "撤销" }, { role: "redo", label: "重做" }, line, { role: "cut", label: "剪切" }, { role: "copy", label: "拷贝" }, { role: "paste", label: "粘贴" },
      { role: "pasteAndMatchStyle", label: "粘贴并匹配样式" }, { role: "selectAll", label: "全选" }] },
    { label: "前往", submenu: [{ label: "搜索项目", accelerator: "Command+K", click: () => {
      const contents = BrowserWindow.getFocusedWindow()?.webContents;
      if (!contents) return;
      const previewFocus = rememberPreviewFocus(contents);
      contents.focus();
      contents.send(channels.search, previewFocus);
    } }] },
    { label: "显示", submenu: [{ role: "resetZoom", label: "实际大小" }, { role: "zoomIn", label: "放大" }, { role: "zoomOut", label: "缩小" }, line, { role: "togglefullscreen", label: "全屏" }] },
    { label: "窗口", role: "window", submenu: [{ role: "close", label: "关闭窗口" }, { role: "minimize", label: "最小化" }, { role: "zoom", label: "缩放" }, line, { role: "front", label: "全部置于顶层" }] },
  ]);
}
