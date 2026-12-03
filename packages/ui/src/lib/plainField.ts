// The look of every control that takes input (Input, Textarea, Select), as one plain class string: the sign-in page is part of the first load
// and does not carry Input itself (it brings tailwind-merge), so it draws its fields with this string. No imports, so importing it costs a string.
// Drawn as the drawings draw a field (WorkE's milestone select, AgentE's input, TodayE's 跳到): a 1px strong line round the field colour, 10px
// corners. The line is what shows where to type: on a card the field colour is the card's own (both #171c27 in the dark palette), so without it
// the box is not there at all. The base focus outline draws inward. An invalid field keeps that single outline red when focused.
export const fieldControl = "w-full rounded-md border border-line-strong bg-field px-3 text-small text-foreground "
  + "placeholder:text-muted-foreground disabled:opacity-50 "
  + "aria-[invalid=true]:border-destructive aria-[invalid=true]:not-focus-visible:shadow-[inset_0_0_0_0.5px_var(--danger)] aria-[invalid=true]:focus-visible:outline-destructive";
