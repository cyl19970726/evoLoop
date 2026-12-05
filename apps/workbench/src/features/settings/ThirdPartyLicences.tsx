// 第三方许可, at the foot of 线上版本 in 项目设置: the fonts the interface carries are under the SIL Open Font License 1.1, whose full text
// travels with them. The build also puts it in dist/licenses/ (apps/workbench/vite.config.mjs); here the same text can be read in the page.
// A quiet link that opens a dialog; the texts load only then.
import { useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@evoloop/ui";
import type { fontLicenceTexts } from "./fontLicenceTexts";

type Texts = typeof fontLicenceTexts;

export function ThirdPartyLicences() {
  const [texts, setTexts] = useState<Texts | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (texts) return;
    setFailed(false);
    import("./fontLicenceTexts").then(module => setTexts(module.fontLicenceTexts), () => setFailed(true));
  };
  return <Dialog onOpenChange={open => { if (open) load(); }}>
    <DialogTrigger asChild><Button variant="link" className="h-auto p-0 text-caption" data-third-party="">第三方许可</Button></DialogTrigger>
    <DialogContent className="max-h-[min(720px,calc(100dvh-32px))] w-[min(640px,calc(100vw-32px))]">
      <DialogTitle>第三方许可</DialogTitle>
      <DialogDescription>界面用到的两套字体按 SIL Open Font License 1.1 随工作台分发，许可全文如下；构建产物的 licenses 目录里也有同样的文本。其余组件的来源和许可见仓库里的 apps/workbench/THIRD_PARTY.md。</DialogDescription>
      <div role="region" aria-label="许可全文" tabIndex={0} data-licence-texts=""
        className="min-h-0 flex-1 overflow-y-auto rounded-sm outline-none focus-visible:shadow-[var(--focus-ring)]">
        {failed ? <p role="alert" className="m-0 text-small text-destructive">许可全文没有读到，关闭后再打开会重新读取。</p>
          : !texts ? <p role="status" className="m-0 text-small text-muted-foreground">正在读取许可全文…</p>
          : texts.map(font => <section key={font.name} className="mb-4 last:mb-0">
            <h3 className="m-0 text-small font-semibold text-foreground">{font.name}<span className="ml-2 font-normal text-muted-foreground">{font.use}</span></h3>
            <pre className="m-0 mt-2 whitespace-pre-wrap break-words rounded-md bg-field p-3 font-mono text-caption text-text-secondary">{font.text}</pre>
          </section>)}
      </div>
    </DialogContent>
  </Dialog>;
}
