import { CommandFailure, exitCodeOf, type Failure } from '../../src/cli/failure'

/** How a command's engine ended, as the runner (src/cli/contract.ts) reports it: what it returned, or the failure it threw, and the exit code they come to. Any other error rejects. */
export async function ended<Data>(run: Promise<{ data: Data | null, errors?: readonly Failure[] }>): Promise<{ data: Data | null, errors: readonly Failure[], exitCode: number }> {
  const { data, errors = [] } = await run.catch((error: unknown) => {
    if (!(error instanceof CommandFailure)) throw error
    return { data: null, errors: [error.failure] }
  })
  return { data, errors, exitCode: exitCodeOf(errors) }
}
