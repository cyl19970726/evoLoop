// Cards and segmented controls as drawn (DEC-058; the drawings' .box and .seg, docs/frontend/components.md).
import * as React from "react";
import { cn } from "../lib/cn";
import { Button, type ButtonProps } from "./button";

/**
 * A card: 14px corners, the card colour, a 1px line and (dark only) a faint light along its top edge. Pages put their
 * own padding and gap after it. The larger containers of 今天 (the brief, the milestone card) keep `rounded-xl` (16px).
 */
export const cardSurface = "rounded-lg border border-border bg-raised shadow-card";

/**
 * The small grey title of a group in the inner rail (the drawings' `.cap`: 简报, 系统层, 业务层): 12px muted, 10px above and at the sides,
 * 2px below. Pages put it on the element that names the group.
 */
export const railGroupTitle = "block px-2.5 pb-0.5 pt-2.5 text-caption font-normal text-muted-foreground";

export interface SegmentedProps extends React.HTMLAttributes<HTMLDivElement> {
  /** What the track sits on: the work panel (the track is the card colour) or a card or menu (the track is the panel colour). */
  ground?: "panel" | "card" | undefined;
}

/** The track of a segmented control: 12px corners, 4px inside, segments of equal width 4px apart. */
export const segmentedTrack = (ground: SegmentedProps["ground"] = "panel") =>
  cn("grid auto-cols-fr grid-flow-col gap-1 rounded-seg p-1", ground === "card" ? "bg-background" : "bg-raised");
/** One segment, and the chosen one: 9px corners, the chosen fill with its top light, heavier text. */
export const segmentClass = "h-(--control-height-compact) min-w-0 rounded-seg-item px-2.5 text-label font-normal text-text-secondary hover:bg-transparent hover:text-foreground";
export const segmentChosenClass = "bg-chosen font-semibold text-foreground shadow-chosen hover:bg-chosen";

export const Segmented = React.forwardRef<HTMLDivElement, SegmentedProps>(({ ground, className, ...props }, ref) =>
  <div ref={ref} className={cn(segmentedTrack(ground), className)} {...props} />);
Segmented.displayName = "Segmented";

export interface SegmentedItemProps extends Omit<ButtonProps, "variant" | "size"> {
  /** The segment that is chosen. Said as `aria-selected` for a tab, `aria-checked` for a radio, `aria-pressed` otherwise. */
  selected: boolean;
}

export const SegmentedItem = React.forwardRef<HTMLButtonElement, SegmentedItemProps>(({ selected, className, role, ...props }, ref) => {
  const state = role === "tab" ? { "aria-selected": selected } : role === "radio" ? { "aria-checked": selected } : { "aria-pressed": selected };
  return <Button ref={ref} role={role} variant="ghost" size="inline" data-chosen={selected ? "" : undefined} {...state}
    className={cn(segmentClass, selected && segmentChosenClass, className)} {...props} />;
});
SegmentedItem.displayName = "SegmentedItem";
