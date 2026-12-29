/** The writers' room's own reasons to refuse (backend/writersRoom.ts and the functions beside it), in its words. */
const ROOM_REASONS: Record<string, string> = {
  passkey_required: 'On the public demo, the models work for people who signed in with a passkey. Add one on your security page, then sign in with it.',
  too_long: 'A message takes up to 2,000 characters.',
  idea_length: 'An idea takes up to 200 characters.',
  note_length: 'A note takes up to 5,000 characters.',
}

/** The room's sentence for a refusal of its own, read alike from a composable's `error` and from what a call threw. */
export function roomRefusal(error: unknown): string | undefined {
  const reason = (error as { data?: { reason?: unknown } } | null | undefined)?.data?.reason
  return typeof reason === 'string' ? ROOM_REASONS[reason] : undefined
}
