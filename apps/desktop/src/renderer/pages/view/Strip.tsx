/** Under a picture: the others in its folder. Those looked at before are small pictures, the others a mark and their name. */
import { useEffect, useMemo, useRef } from "react";
import { IconButton } from "@evoloop/ui";
import { ChevronLeft, ChevronRight, Image as ImageMark } from "lucide-react";
import { useIO } from "../scene/io";
import { nameOf } from "./paths";
import { lookedAt, useRemembered, type Seen } from "./remembered";
import { svgPicture } from "./svg";
import { usePicture } from "./usePicture";

/** A small copy the service already has: asking for it again keeps nothing more. */
function Small({ path, mediaId }: { path: string; mediaId: string }) {
  const { media } = useIO();
  const { shown } = usePicture(path, mediaId, () => media(mediaId, "thumb"));
  return shown ? <img src={shown.url} alt="" draggable={false} className="size-full object-cover" /> : <ImageMark size={16} aria-hidden="true" />;
}
function Drawn({ text }: { text: string }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([svgPicture(text).text], { type: "image/svg+xml" })), [text]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img src={url} alt="" draggable={false} className="picture-ground size-full object-contain" />;
}
const picture = (path: string, seen: Seen) => "mediaId" in seen ? <Small path={path} mediaId={seen.mediaId} /> : <Drawn text={seen.svg} />;

export default function Strip({ sessionId, paths, chosen, choose }: { sessionId: string; paths: string[]; chosen: string; choose(path: string): void }) {
  const seen = useRemembered(), at = paths.indexOf(chosen), current = useRef<HTMLButtonElement>(null);
  const step = (by: number) => choose(paths[(at + by + paths.length) % paths.length]!);
  useEffect(() => { current.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [chosen]);
  return (
    <nav aria-label="同一个文件夹里的图" className="@container flex flex-none items-center justify-center border-t border-border px-2 py-2">
      <IconButton compact label="上一张" icon={<ChevronLeft aria-hidden="true" />} onClick={() => step(-1)} />
      {/* In a column with no room for one of them beside the arrows, they are put away: the arrows and the name above still say. */}
      <div className="flex min-w-0 gap-1.5 overflow-x-auto px-2 @max-[11rem]:hidden">
        {paths.map(path => {
          const known = seen(lookedAt(sessionId, path));
          return (
            <button key={path} ref={path === chosen ? current : undefined} type="button" aria-label={nameOf(path)} title={nameOf(path)} aria-current={path === chosen ? "true" : undefined}
              onClick={() => choose(path)} className={`flex h-12 flex-none flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md border-2 bg-field ${known ? "w-12" : "w-20 px-1"} ${path === chosen ? "border-foreground" : "border-transparent hover:border-line-strong"}`}>
              {known ? picture(path, known) : <><ImageMark size={14} aria-hidden="true" className="flex-none text-text-secondary" /><span className="w-full truncate text-center text-caption text-text-secondary">{nameOf(path)}</span></>}
            </button>
          );
        })}
      </div>
      <IconButton compact label="下一张" icon={<ChevronRight aria-hidden="true" />} onClick={() => step(1)} />
    </nav>
  );
}
