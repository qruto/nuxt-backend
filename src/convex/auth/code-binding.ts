import { APIError } from 'better-auth/api'
import { constantTimeEqual } from 'better-auth/crypto'
import { OTP_EXPIRES_IN_SECONDS } from '../core/constants.js'
import type { AuthHookCtx } from './request-session.js'
import { authRefusal } from './refusals.js'
import { type AuthLibrarySecretConfig, contextSecrets, firstVerified } from '../core/secrets.js'

// A sign-in code works only in the browser that asked for it. Asking sets
// an HttpOnly cookie on the auth route that names the one code it goes
// with: a MAC, under the auth secret and tagged for sign-in, of the stored
// code (its keyed hash, its address and its expiry, which a wrong guess
// keeps: Better Auth then writes the row anew, under a new id). Checking the code needs that cookie, so a code read over
// someone's shoulder or typed into a phishing page signs nobody in
// elsewhere. Better Auth's email OTP plugin has no binding of its own
// (checked 2026-11-07, Better Auth 1.7).

/** The cookie's name, under Better Auth's prefix (`__Secure-better-auth.sign_in_code` over HTTPS). */
const CODE_COOKIE = 'sign_in_code'

/** The route that sends a code, and the one that signs in with it. */
const SEND_CODE_PATH = '/email-otp/send-verification-otp'
const SIGN_IN_PATH = '/sign-in/email-otp'

const encoder = new TextEncoder()

/** A stored code: the emailOTP plugin's row, `<hash>:<attempts>` under `sign-in-otp-<address>`. */
interface StoredCode { identifier: string, value: string, expiresAt: Date | string | number }

/** The MAC of a stored code, tagged for sign-in: what the cookie holds. The attempt count is no part of it. */
async function bindingOf(secret: string, code: StoredCode): Promise<string> {
  const at = code.value.lastIndexOf(':')
  const stored = at === -1 ? code.value : code.value.slice(0, at)
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`sign-in-code:${code.identifier}:${new Date(code.expiresAt).getTime()}:${stored}`))
  return Array.from(new Uint8Array(mac), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The JSON body a hook sees, or nothing. */
function bodyOf(ctx: { body?: unknown }): Record<string, unknown> {
  return ctx.body && typeof ctx.body === 'object' ? ctx.body as Record<string, unknown> : {}
}

/** The emailOTP plugin's key for an address's code of a type, from the lower-cased address as the plugin does: a padded one has none, here as on the route. */
export function codeIdentifier(type: string, address: string): string {
  return `${type}-otp-${address.toLowerCase()}`
}

/**
 * The code waiting under `identifier`, for a check about to compare a
 * guess with it. With none, or an expired one, the check is refused here in
 * the route's own words: the route reads the code again, and would compare
 * the guess with one stored in between, which no guard had counted or tied
 * to a browser.
 */
export async function waitingCode(ctx: AuthHookCtx, identifier: string): Promise<StoredCode> {
  const row = await ctx.context.internalAdapter.findVerificationValue(identifier)
  if (!row) throw new APIError('BAD_REQUEST', { code: 'INVALID_OTP', message: 'Invalid OTP' })
  if (new Date(row.expiresAt).getTime() <= Date.now()) throw new APIError('BAD_REQUEST', { code: 'OTP_EXPIRED', message: 'OTP expired' })
  return row
}

/** A stored code no typed one matches: random where the hash of a code would be. */
function unmatchable(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The cookie as this request writes it: HttpOnly, on the auth route, as long as a code lives. */
function codeCookie(ctx: AuthHookCtx, maxAge: number) {
  const cookie = ctx.context.createAuthCookie(CODE_COOKIE, { maxAge, path: ctx.context.options.basePath || '/' })
  return cookie
}

/**
 * Set the cookie that names the code a sign-in code request just stored,
 * once the route answered. Nothing for any other route or code type, or a
 * request the route refused.
 */
export async function bindCodeToBrowser(ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== SEND_CODE_PATH) return
  const { email, type } = bodyOf(ctx)
  const returned = (ctx.context as { returned?: unknown }).returned
  if (type !== 'sign-in' || typeof email !== 'string' || returned === undefined || returned instanceof Error) return
  await bindTo(ctx, email)
}

/** Set the cookie of the sign-in code an address has waiting. */
async function bindTo(ctx: AuthHookCtx, address: string): Promise<void> {
  const row = await ctx.context.internalAdapter.findVerificationValue(codeIdentifier('sign-in', address))
  if (!row) return
  const { name, attributes } = codeCookie(ctx, OTP_EXPIRES_IN_SECONDS)
  ctx.setCookie(name, await bindingOf(ctx.context.secret, row), attributes)
}

/**
 * What a code request for a passkey-only account stores in a code's place:
 * a row no typed code matches, with the cookie a sign-in code gets. The
 * request and every check after it answer, count and expire as for any
 * address, so nothing tells the account apart.
 */
export async function storeDecoyCode(ctx: AuthHookCtx, type: string, address: string): Promise<void> {
  const identifier = codeIdentifier(type, address)
  await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier)
  await ctx.context.internalAdapter.createVerificationValue({ identifier, value: `${unmatchable()}:0`, expiresAt: new Date(Date.now() + OTP_EXPIRES_IN_SECONDS * 1000) })
  if (type === 'sign-in') await bindTo(ctx, address)
}

/** Make a waiting code one no typed code matches, its attempts kept: the route then answers every guess as a wrong one. */
export async function spoilCode(ctx: AuthHookCtx, identifier: string): Promise<void> {
  const { value } = await waitingCode(ctx, identifier)
  await ctx.context.internalAdapter.updateVerificationByIdentifier(identifier, { value: `${unmatchable()}${value.slice(value.lastIndexOf(':'))}` })
}

/**
 * Refuse a sign-in code checked in another browser than the one that asked
 * for it, before the code is read: `invalid_input` on `otp`, reason
 * `other_browser`. With no live code for the address, it is a wrong code
 * ({@link waitingCode}).
 */
export async function assertCodeBrowser(ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== SIGN_IN_PATH) return
  const { email } = bodyOf(ctx)
  if (typeof email !== 'string') return
  const row = await waitingCode(ctx, codeIdentifier('sign-in', email))
  const held = ctx.getCookie(codeCookie(ctx, 0).name) ?? ''
  const bound = await firstVerified(contextSecrets(ctx.context as { secret: string, secretConfig?: AuthLibrarySecretConfig }), async secret => constantTimeEqual(held, await bindingOf(secret, row)))
  if (!bound) {
    throw authRefusal('invalid_input', { field: 'otp', reason: 'other_browser' })
  }
}

/** Once a code signed in, its cookie goes: it names a code that no longer exists. */
export function clearCodeCookie(ctx: AuthHookCtx): void {
  if (ctx.path !== SIGN_IN_PATH) return
  const returned = (ctx.context as { returned?: unknown }).returned
  if (returned === undefined || returned instanceof Error) return
  const { name, attributes } = codeCookie(ctx, 0)
  ctx.setCookie(name, '', { ...attributes, maxAge: 0 })
}
