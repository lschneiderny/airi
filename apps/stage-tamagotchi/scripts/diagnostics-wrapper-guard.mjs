import fs from 'node:fs/promises'
// Loaded with `--import` into each wrapper process of `build-diagnostics-wrapper.test.ts`.
import process from 'node:process'

import { ChildProcess } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'

// The wrapper must neither connect nor start a program, such as the app. Only the socket that a test names is open.
const { connect } = Socket.prototype
for (const [owner, name] of [[Socket.prototype, 'connect'], [ChildProcess.prototype, 'spawn']]) {
  owner[name] = function (...args) {
    // `createConnection` passes its options in one normalized array.
    const [options] = args.flat()
    if (name === 'connect' && process.env.LIVE_SOCKET && options?.path === process.env.LIVE_SOCKET)
      return connect.apply(this, args)
    process.stderr.write(`guard: ${name}\n`)
    process.exit(99)
  }
}

// Simulates an updater that replaces the state file right after each of the first reads.
const { STATE_CHANGES = '0', NEXT_STATE } = process.env
const readFile = fs.readFile
let changes = Number(STATE_CHANGES)
fs.readFile = async (path, ...rest) => {
  const content = await readFile(path, ...rest)
  if (changes > 0 && String(path).endsWith('state.json')) {
    await fs.writeFile(path, `${await readFile(NEXT_STATE, 'utf8')}${' '.repeat(changes)}`)
    changes--
  }
  return content
}
syncBuiltinESMExports()
