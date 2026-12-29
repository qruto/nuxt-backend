/**
 * Whether a session was opened by a recovery code and its passkey is still
 * to be saved: it may do that alone, and the deployment gives it no token.
 */
export function isRecoverySession(data: unknown): boolean {
  return (data as { session?: { passkeyRecovery?: unknown } } | null | undefined)?.session?.passkeyRecovery === true
}
