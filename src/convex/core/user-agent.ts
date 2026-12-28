// The browser and the system a user agent names: one of a few known names
// each, never text of the agent's own. Runtime-neutral: the sign-in emails
// and alerts read a request's, the session lists each session's, so one
// device has one name everywhere.

/** Browsers by the token their user agent carries, most specific first: Edge and Opera also say Chrome. */
const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\//, 'Opera'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/\d[^ ]* .*Safari\//, 'Safari'],
]

/** Systems, most specific first: an iPhone's user agent also says `like Mac OS X`, an Android phone's `Linux`. */
const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:iPhone|iPad|iPod)\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bLinux\b/, 'Linux'],
]

function firstMatch(table: ReadonlyArray<readonly [RegExp, string]>, value: string): string | null {
  return table.find(([pattern]) => pattern.test(value))?.[1] ?? null
}

/** The browser and the operating system a user agent names, each `null` when nothing in it is recognisable. Product names, so no language's. */
export function parseUserAgent(userAgent?: string | null): { browser: string | null, os: string | null } {
  return { browser: firstMatch(BROWSERS, userAgent ?? ''), os: firstMatch(SYSTEMS, userAgent ?? '') }
}
