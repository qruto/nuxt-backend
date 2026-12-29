/** The writers' room's own reasons to refuse (backend/writersRoom.ts and the functions beside it), in its words. */
const ROOM_REASONS: Record<string, string> = {
  passkey_required: 'On the public demo, the models work for people who signed in with a passkey. Add one on your security page, then sign in with it.',
  too_long: 'A message takes up to 2,000 characters.',
  idea_length: 'An idea takes up to 200 characters.',
  note_length: 'A note takes up to 5,000 characters.',
}

/**
 * A refusal of the writers' room as the page says it: its own reasons in the
 * room's words, every other one in the app's. App config has no place for
 * them: `forbidden_passkey_required` there speaks of a strip's idea.
 */
export function useRoomErrors() {
  const { errorMessage } = useLabels('errors')
  return (error: unknown): string => {
    // A composable's `error` and what a call threw both hold the reason here.
    const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
    return (typeof reason === 'string' ? ROOM_REASONS[reason] : undefined) ?? errorMessage(error)
  }
}
