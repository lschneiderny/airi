/**
 * Runs the steps one after the other, each one even when an earlier one failed. After the last step it throws the first
 * failure and logs the others, so that no failure is lost.
 */
export async function runEvery(steps: Iterable<() => Promise<void> | void>): Promise<void> {
  const failures: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    }
    catch (error) {
      failures.push(error)
    }
  }
  if (failures.length === 0)
    return
  for (const failure of failures.slice(1))
    console.error('Another step failed too:', failure)
  throw failures[0]
}
