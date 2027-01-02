/**
 * The button of the client (board 137), the same on every page. Four looks: the one thing of its place, another choice, one that may be left alone,
 * and one that loses what cannot be got back. A page adds where it stands (`className`), not how it looks.
 */
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@evoloop/ui";
import { LoaderCircle } from "lucide-react";

const looks = {
  primary: "bg-brand text-on-brand hover:bg-brand-hover aria-disabled:hover:bg-brand",
  secondary: "border border-line-strong text-foreground hover:bg-selected aria-disabled:hover:bg-transparent",
  ghost: "text-text-secondary hover:bg-selected hover:text-foreground disabled:hover:text-text-secondary aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-secondary",
  danger: "border border-line-strong text-destructive hover:bg-selected aria-disabled:hover:bg-transparent",
};

// Pressed it draws in; the keyboard's ring is outside it; what cannot be pressed is dimmed and stays as it is.
const shape = "inline-flex h-8 flex-none items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 text-label font-semibold transition-[background-color,opacity,scale] duration-100 active:scale-[.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground disabled:cursor-default disabled:opacity-45 disabled:active:scale-100 disabled:hover:bg-transparent aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:active:scale-100";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof looks;
  /** What it does is under way: a mark turns before its words. */
  busy?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ variant = "secondary", busy, type, className, children, ...rest }, ref) =>
  <button ref={ref} type={type ?? "button"} className={cn(shape, looks[variant], variant === "primary" && "disabled:hover:bg-brand", busy && "disabled:opacity-100 aria-disabled:opacity-100", className)} {...rest}>
    {busy && <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}{children}
  </button>);
Button.displayName = "Button";
