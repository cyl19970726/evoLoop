// The primary Button's look as one plain class string, for the few places in the workbench's first load (the sign-in page, a page that
// stopped rendering) that do not carry Button itself: it brings tailwind-merge and class-variance-authority. No imports, so importing it
// costs a string. packages/ui/test/components.test.ts checks it renders the same classes as <Button variant="primary">.
export const plainPrimaryButton = "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md border-0 outline-none "
  + "transition-[background-color,box-shadow] duration-150 focus-visible:shadow-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 "
  + "[&_svg]:pointer-events-none [&_svg]:shrink-0 bg-brand text-on-brand hover:bg-brand-hover active:bg-brand-pressed h-[38px] px-4 text-small font-semibold [&_svg]:size-4";
