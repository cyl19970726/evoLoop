// The primary Button's look as one plain class string, for the few places in the workbench's first load (the sign-in page, a page that
// stopped rendering) that do not carry Button itself: it brings tailwind-merge and class-variance-authority. No imports, so importing it
// costs a string. Those buttons are text only, so Button's icon classes (gap-2 and the [&_svg] ones) are left out to keep the first load
// small. packages/ui/test/components.test.ts checks it is <Button variant="primary"> less exactly those.
export const plainPrimaryButton = "inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-md border-0 outline-none "
  + "transition-[background-color,box-shadow] duration-150 focus-visible:shadow-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 "
  + "bg-brand text-on-brand hover:bg-brand-hover active:bg-brand-pressed h-[38px] px-4 text-small font-semibold";
