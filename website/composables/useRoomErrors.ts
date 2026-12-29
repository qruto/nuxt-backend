/**
 * A refusal of the writers' room as the page says it: its own reasons
 * (backend/writersRoom.ts and the functions beside it) in the room's words,
 * every other one in the app's.
 */
export function useRoomErrors() {
  const { errorMessage } = useLabels('errors', {
    forbidden_passkey_required: 'On the public demo, the models work for people who signed in with a passkey. Add one on your security page, then sign in with it.',
    invalid_input_too_long: 'A message takes up to 2,000 characters.',
    invalid_input_idea_length: 'An idea takes up to 200 characters.',
    invalid_input_note_length: 'A note takes up to 5,000 characters.',
  })
  return errorMessage
}
