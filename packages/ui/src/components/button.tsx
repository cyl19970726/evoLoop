import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/cn";

/**
 * Buttons are 10px-radius controls (`--radius-control`). One primary (brand, solid: ink green in light, blue in dark) button per screen; the secondary is an outline button (panel colour with a strong hairline); a selected row or tab is a neutral fill with heavier text and nothing else. Links are green (accent).
 * Three variants are not pills: `link` is an action written as a link inside text, `row` is a row or card that picks
 * what the page shows (aria-pressed or aria-current marks the chosen one), `tab` is one tab in a strip (aria-selected).
 * They take the `inline` size unless another is given: no height, padding or type size of their own.
 */
export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md border-0 font-medium outline-none transition-[background-color,box-shadow] duration-150 focus-visible:shadow-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-brand text-on-brand hover:bg-brand-hover active:bg-brand-pressed",
        // The drawings' .btn: its 1px strong line and, in dark only, a 5% top light (shadow-button); a page writes no shadow of its own.
        secondary: "bg-brand-soft text-on-brand-soft shadow-button hover:bg-brand-soft-hover active:bg-brand-soft-pressed focus-visible:shadow-[var(--focus-ring)]",
        ghost: "bg-transparent text-text-secondary hover:bg-field hover:text-foreground",
        danger: "bg-danger-soft text-destructive hover:bg-selected",
        link: "rounded-sm bg-transparent font-normal text-primary underline-offset-4 hover:underline disabled:text-muted-foreground disabled:opacity-100",
        row: "selected-mark w-full justify-start whitespace-normal rounded-md bg-transparent text-left font-normal text-text-secondary hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]",
        tab: "selected-mark rounded-md bg-transparent px-2.5 py-1 text-small font-normal text-text-secondary hover:bg-selected focus-visible:shadow-[var(--focus-ring)]",
      },
      size: {
        // The drawings' page-header buttons (.btn: 今天's 重新读取; .primary: 新建任务): 38px, 14px text at 600, a 16px icon 8px from it;
        // 14px in at the sides, 16px for the primary (compound variant below).
        default: "h-[38px] px-3.5 text-small font-semibold [&_svg]:size-4",
        compact: "h-(--control-height-compact) px-3 text-label [&_svg]:size-3.5",
        // 36px with a 20px icon, as drawn (.icon-btn); compact 32px with 16px. Both are above the 24px minimum target (WCAG 2.5.8). The hit
        // area is the drawn square and nothing more: an invisible 44px extension laid over the neighbours took taps meant for the button next
        // to it (inventory B28, found when package 1 was accepted). Where the drawings draw a 44px key (the phone's top bar) the key is drawn at 44.
        icon: "size-9 p-0 [&_svg]:size-5",
        "icon-compact": "size-8 p-0 [&_svg]:size-4",
        inline: "",
      },
    },
    // The primary is 16px in at the sides; a ghost button keeps 500, so it stays a step below the secondary and the primary (600).
    compoundVariants: [{ variant: "primary", size: "default", className: "px-4" }, { variant: "ghost", size: "default", className: "font-medium" }],
    defaultVariants: { variant: "secondary", size: "default" },
  },
);

type Variant = VariantProps<typeof buttonVariants>["variant"];
const inlineVariants: ReadonlyArray<Variant> = ["link", "row", "tab"];

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render the child element (for example a link) with button styling. */
  asChild?: boolean | undefined;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, type, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  const resolvedSize = size ?? (inlineVariants.includes(variant) ? "inline" : undefined);
  return <Comp ref={ref} type={asChild ? undefined : type ?? "button"} className={cn(buttonVariants({ variant, size: resolvedSize }), className)} {...props} />;
});
Button.displayName = "Button";

export interface IconButtonProps extends Omit<ButtonProps, "size" | "aria-label" | "children"> {
  /** Readable name, used for aria-label and the hover hint. Required: an icon alone is not a name. */
  label: string;
  icon: React.ReactNode;
  compact?: boolean | undefined;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(({ label, icon, compact, variant = "ghost", title, ...props }, ref) => (
  <Button ref={ref} variant={variant} size={compact ? "icon-compact" : "icon"} aria-label={label} title={title ?? label} {...props}>
    {icon}
  </Button>
));
IconButton.displayName = "IconButton";
