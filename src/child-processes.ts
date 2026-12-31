import { type ChildProcess, spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

/** The signals that end a process without running its `exit` listeners. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** The children running now that must not outlive this process. */
const running = new Set<ChildProcess>()

/**
 * The spawn option that puts a child in a process group of its own, so what it
 * starts can be stopped with it: the Convex CLI starts a local backend for the
 * length of one command. The terminal's Ctrl-C no longer reaches such a child,
 * so it belongs with {@link endWithProcess}. Windows has no groups; there the
 * process tree is ended.
 */
export const OWN_GROUP = { detached: process.platform !== 'win32' } as const

/** Send `signal` to `child` and to what it started: its group (see {@link OWN_GROUP}), or its tree on Windows, where every signal ends a process at once. */
function signalAll(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    // fallow-ignore-next-line security-sinks -- a fixed system command on the pid of a child this process started, no shell; verified 2026-12-29
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    process.kill(-child.pid, signal)
  }
  catch {
    // It leads no group: it was spawned into this process's, or it is gone.
    child.kill(signal)
  }
}

/** SIGKILL, since nothing is left to see whether a gentler signal worked. */
function endRunning(): void {
  for (const child of running) signalAll(child, 'SIGKILL')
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
 * End `child`, and what it started in its group, with this process, however it ends: it exits while the child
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

/** Whether something still runs in the group `child` led (see {@link OWN_GROUP}). Always false on Windows, which has no groups. */
function groupRuns(child: ChildProcess): boolean {
  if (child.pid === undefined || process.platform === 'win32') return false
  try {
    return process.kill(-child.pid, 0)
  }
  catch (error) {
    // Any other error says that it cannot be signalled, not that it is gone.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/**
 * Resolves once what `child` started in its group has ended too, or after
 * `limit` milliseconds. The Convex CLI only asks the local backend it started
 * to stop, and exits before it has: the next command would find that backend
 * still answering, take it for its own and lose it halfway.
 */
export async function groupEnded(child: ChildProcess, limit = STOP_GRACE): Promise<void> {
  const deadline = Date.now() + limit
  while (groupRuns(child) && Date.now() < deadline) await sleep(50)
}

/** How long a child has to end after SIGTERM. */
const STOP_GRACE = 5_000

/**
 * Stop `child` and what it started in its group: SIGTERM, then SIGKILL when
 * it has not closed within `grace` milliseconds. A process may listen to SIGTERM and stay, as the Convex CLI
 * does in a Vercel build. Its output is let go of too, so a process of its
 * own that still holds it cannot keep `close` from coming. What outlives the
 * child in its group gets the SIGKILL too.
 */
export function stopChild(child: ChildProcess, grace = STOP_GRACE): void {
  signalAll(child, 'SIGTERM')
  const timer = setTimeout(() => {
    signalAll(child, 'SIGKILL')
    child.stdout?.destroy()
    child.stderr?.destroy()
  }, grace)
  child.once('close', () => {
    if (!groupRuns(child)) clearTimeout(timer)
  })
}
