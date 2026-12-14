/**
 * A key pressed while an input method (Japanese, Chinese, Korean…) is composing belongs to the
 * IME: Enter commits the candidate and Escape cancels it. Acting on it as well would close a
 * dialog or the note in the middle of a word (UX27-37). Chrome and Safari report the Enter that
 * ends a composition with `keyCode` 229 and, in Safari, `isComposing` already false.
 */
export function isImeComposing(event: { isComposing: boolean; keyCode: number }): boolean {
  return event.isComposing || event.keyCode === 229;
}
