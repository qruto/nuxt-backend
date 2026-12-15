import type { ChildProcess } from 'node:child_process'

/** The signals that end a process without running its `exit` listeners. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** The children running now that must not outlive this process. */
const running = new Set<ChildProcess>()

/** SIGKILL, since nothing is left to see whether a gentler signal worked. */
function endRunning(): void {
  for (const child of running) child.kill('SIGKILL')
}

/** Ends the children, then this process as the signal would have, unless another listener decides that. */
function endOnSignal(signal: NodeJS.Signals): void {
  endRunning()
  if (process.listenerCount(signal) > 1) return
  unwatch()
  process.kill(process.pid, signal)
}

function watch(): void {
  process.on('exit', endRunning)
  for (const signal of STOP_SIGNALS) process.on(signal, endOnSignal)
}

function unwatch(): void {
  process.off('exit', endRunning)
  for (const signal of STOP_SIGNALS) process.off(signal, endOnSignal)
}

/**
 * End `child` with this process, however it ends: it exits while the child
 * still runs, or a signal stops it. A signal sent to this process alone does
 * not reach the child, and the timer that would have ended it is gone with
 * this process, so a child that hangs would run until the machine restarts.
 * Only a SIGKILL of this process still leaves it.
 */
export function endWithProcess<T extends ChildProcess>(child: T): T {
  if (running.size === 0) watch()
  running.add(child)
  const ended = () => {
    if (running.delete(child) && running.size === 0) unwatch()
  }
  child.once('exit', ended)
  child.once('error', ended)
  return child
}

/** How long a child has to end after SIGTERM. */
const STOP_GRACE = 5_000

/**
 * Stop `child`: SIGTERM, then SIGKILL when it has not closed within `grace`
 * milliseconds. A process may listen to SIGTERM and stay, as the Convex CLI
 * does in a Vercel build. Its output is let go of too, so a process of its
 * own that still holds it cannot keep `close` from coming.
 */
export function stopChild(child: ChildProcess, grace = STOP_GRACE): void {
  child.kill()
  const timer = setTimeout(() => {
    child.kill('SIGKILL')
    child.stdout?.destroy()
    child.stderr?.destroy()
  }, grace)
  child.once('close', () => clearTimeout(timer))
}
