#!/usr/bin/env node
import { session, SessionFailure } from '../core/xianyu-session.js'
const args = process.argv.slice(2)
if (args[0] === '--help')
  console.log(
    'Linux CATBUS_HOME · Xianyu web only · offline\ncatbus-session inspect\ncatbus-session export|verify|import <archive> < 32-byte-random-key-file',
  )
else
  try {
    console.log(JSON.stringify(await session(args)))
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    const reason =
      e instanceof SessionFailure ? e.message : code === 'EEXIST' ? 'TARGET_EXISTS' : code === 'ENOENT' ? 'MISSING_DIRECTORY' : 'IO_FAILED'
    console.error(JSON.stringify({ ok: false, reason }))
    process.exitCode = 2
  }
