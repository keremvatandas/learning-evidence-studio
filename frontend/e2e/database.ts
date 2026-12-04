import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The run's throwaway SQLite file. Keyed by the runner's pid, which the
 * config and the global teardown share; workers compute a path they never use.
 */
export const DATABASE_PATH = join(tmpdir(), `studio-e2e-${process.pid}.db`)

/** Delete the database with its write-ahead log files, if present. */
export function removeDatabase() {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${DATABASE_PATH}${suffix}`, { force: true })
  }
}
