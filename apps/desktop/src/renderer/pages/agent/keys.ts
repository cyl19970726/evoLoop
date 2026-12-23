/** The number a key press chooses with, or null: not while the person is in a box of any kind, or choosing a word in the input method. */
export function digitKey(event: { key: string; keyCode?: number; isComposing?: boolean; repeat: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: unknown }): number | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing || event.keyCode === 229 || !/^[1-9]$/.test(event.key)) return null;
  const at = event.target as { isContentEditable?: boolean; tagName?: string } | null;
  if (at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName ?? ""))) return null;
  return Number(event.key);
}
