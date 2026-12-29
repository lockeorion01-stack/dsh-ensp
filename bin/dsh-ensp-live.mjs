#!/usr/bin/env node
// Opt-in live verification. Never included in npm test. Uses an already-open,
// isolated topology; does not configure devices or accept unknown dialogs.
import { mkdir, open, realpath, stat } from 'node:fs/promises'
import { resolve, relative, isAbsolute, dirname } from 'node:path'
import { createRegistry } from '../mcp/server.js'
import { runLiveVerification } from '../lib/live-preflight.js'
import { processCancellation } from '../lib/execution-control.js'

const args = process.argv.slice(2)
if (args.includes('--help') || args.length === 0) {
  console.log('Usage: node bin/dsh-ensp-live.mjs --workspace DIR --topology FILE --out FILE [--plan FILE]\nOpen the isolated topology first. This starts devices, verifies prompt/VRP, optionally runs a read-only acceptance plan, then stops devices. Windows must be unlocked. No configuration changes or automatic password changes.')
  process.exit(0)
}
const opts = {}
for (let i = 0; i < args.length; i += 2) {
  const key = args[i]
  if (!['--workspace', '--topology', '--out', '--plan'].includes(key) || !args[i+1]?.trim() || args[i+1].startsWith('--') || opts[key]) throw new Error('Invalid/duplicate arguments; see --help')
  opts[key] = args[i+1]
}
if (!opts['--workspace'] || !opts['--topology'] || !opts['--out']) throw new Error('workspace, topology and out are required')
const workspace = await realpath(resolve(opts['--workspace']))
const output = resolve(workspace, opts['--out'])
function checkPath(path) {
  const rel = relative(workspace, path)
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) throw Error('Path escapes workspace')
}
checkPath(output)
let ancestor = dirname(output)
for (;;) {
  try { checkPath(await realpath(ancestor)); break }
  catch (error) {
    if (error.code !== 'ENOENT' || dirname(ancestor) === ancestor) throw error
    ancestor = dirname(ancestor)
  }
}
for (const key of ['--topology', '--plan']) {
  if (!opts[key]) continue
  const path = resolve(workspace, opts[key])
  checkPath(path)
  checkPath(await realpath(path))
  if (!(await stat(path)).isFile()) throw Error(key + ' must point to a regular file')
}
await mkdir(dirname(output), { recursive: true })
checkPath(await realpath(dirname(output)))
// Reserve evidence before doing any GUI action; never overwrite an old run.
const registry = createRegistry({ workspace, overrides: { mode: 'job', timeoutMs: 180000 } })
const file = await open(output, 'wx', 0o600)
const cancellation = processCancellation()
let report
try {
  await file.write('{"ok":false,"status":"RUNNING"}\n', 0, 'utf8')
  await file.sync()
  report = await runLiveVerification({
    topology: opts['--topology'], plan: opts['--plan'], output: opts['--out'], signal: cancellation.signal,
    call: (name, args, options) => registry.tools.find(tool => tool.name === name).handler(args, { ...registry.exec, ...options }),
  })
  await file.truncate(0)
  await file.writeFile(JSON.stringify(report, null, 2) + '\n')
  await file.sync()
} finally {
  cancellation.dispose()
  await file.close()
}
console.log(JSON.stringify({ ok: report.ok, output, error: report.error }))
process.exitCode = cancellation.signal.aborted ? 130 : report.ok ? 0 : 1
