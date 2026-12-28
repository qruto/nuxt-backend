/**
 * The attributes of a field that a step's `invalid_input` may name: marked
 * as refused while it does, and described by its note and, then, by the
 * failure message (`errorId`, while that is on the page).
 *
 * @internal
 */
export function refusedField(error: { code?: unknown, data?: unknown } | null, field: string, { noteId, errorId }: { noteId?: string, errorId?: string }): Record<string, string | undefined> {
  const refused = error?.code === 'invalid_input' && (error.data as { field?: unknown } | undefined)?.field === field
  return {
    'aria-invalid': refused ? 'true' : undefined,
    'data-invalid': refused ? '' : undefined,
    'aria-describedby': [noteId, refused ? errorId : undefined].filter(Boolean).join(' ') || undefined,
  }
}
