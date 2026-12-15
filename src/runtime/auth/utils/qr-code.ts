/** A QR code to draw as one SVG path: `size` modules a side, its quiet zone included. */
export interface QrCode {
  size: number
  path: string
}

/** The light border a reader needs around the code, in modules. */
const QUIET_ZONE = 4

/**
 * `text` as a QR code, worked out in the browser: an authenticator link
 * carries the account's secret, so it never goes to a service that draws
 * one. The encoder loads on the first call, so a page pays for it only once
 * a setup opens.
 */
export async function qrCode(text: string): Promise<QrCode> {
  const { encode } = await import('uqr')
  const { data, size } = encode(text, { border: QUIET_ZONE })
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x},${y}h1v1h-1z`] : []))).join('')
  return { size, path }
}
