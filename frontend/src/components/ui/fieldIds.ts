/** Stable ids that tie a control to its hint and error text (aria-describedby). */
export const hintId = (id: string) => `${id}-hint`;
export const errorId = (id: string) => `${id}-error`;

export function describedBy(id: string, hasHint: boolean, hasError: boolean): string | undefined {
  return [hasError && errorId(id), hasHint && hintId(id)].filter(Boolean).join(' ') || undefined;
}
