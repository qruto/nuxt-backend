const warned = new Set<string>()

/** Whether this isolate logs a message for the first time: every generated file would say the same. */
export function firstTime(message: string): boolean {
  if (warned.has(message)) return false
  warned.add(message)
  return true
}
