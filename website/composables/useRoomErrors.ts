/**
 * A refusal of the writers' room as the page says it: its own reasons in the
 * room's words, every other one in the app's. App config has no place for
 * them: `forbidden_passkey_required` there speaks of a strip's idea.
 */
export function useRoomErrors() {
  const { errorMessage } = useLabels('errors')
  return (error: unknown): string => roomRefusal(error) ?? errorMessage(error)
}
