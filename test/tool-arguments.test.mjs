import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createMcpServer, createRegistry } from '../mcp/server.js'
import { preflightAcceptance, validateToolArguments } from '../lib/acceptance-preflight.js'
import { apply, Config } from '../index.js'

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ensp-schema-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const { tools } = createRegistry()
const cliSchema = tools.find(t => t.name === 'ensp_cli').inputSchema
const preview = { port: 23111, commands: ['display version'], dry_run: true }
const preflight = args => preflightAcceptance({ steps: [{ name: 'test', tool: 'ensp_cli', args }] }, tools)

test('normalized input validation follows oneOf, nested requirements and own keys only', () => {
  for (const command of [12, null, {}, { cmd: 1 }, { cmd: 'display version', expct: 'VRP' },
    { cmd: 'display version', replies: [{ expect: 'prompt' }] }]) {
    assert.throws(() => validateToolArguments({ ...preview, commands: [command] }, cliSchema), /commands|oneOf/)
  }
  for (const key of ['constructor', 'toString', '__proto__']) {
    assert.throws(() => validateToolArguments({ ...preview, [key]: true }, cliSchema), /unknown property/)
  }
  assert.doesNotThrow(() => validateToolArguments({ ...preview, commands: [
    { cmd: 'display version', expect: ['VRP'], replies: [{ expect: 'prompt', reply: '' }] },
  ] }, cliSchema))
})

test('static preflight separates file-backed commands and checks conflicting CLI modes', () => {
  assert.doesNotThrow(() => preflight({ port: 2000, commands_file: 'commands.json', dry_run: true }))
  assert.doesNotThrow(() => preflight({ devices: [{ port: 2000, commands_file: 'commands.json' }], dry_run: true }))
  for (const args of [
    { ...preview, commands_file: 'other.json' },
    { list_changes: 'changes', commands_file: 'commands.json' },
    { recover_from: 'journal/manifest.json', commands_file: 'commands.json' },
    { devices: [preview], dry_run: true },
    { devices: [{ port: 2000, commands: ['display version'], expct: ['assert'] }] },
    { devices: [{ port: 2000, commands: ['display version'] }], commands: ['display clock'] },
    { topology_path: 'x.topo', device: 'R', commands: [{ cmd: 'display version', expct: 'VRP' }] },
  ]) assert.throws(() => preflight(args))
})

test('MCP returns structured non-dispatch errors and never writes an invalid build', async t => {
  const dir = await workspace(t)
  const server = createMcpServer({ workspace: dir, quiet: true, overrides: { diagnosticLogging: false } })
  let response
  const send = result => { response = result }
  await server.handleMessage({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, send)
  for (const [name,args] of [
    ['ensp_build', { output_path: 'unexpected.topo', devices: [{ name: 'R', model: 'S5700' }], dryRun: true }],
    ['ensp_cli', { ...preview, commands: [{ cmd: 'display version', expct: 'VRP' }] }],
    ['ensp_scenarios', { query: 88 }],
    ['ensp_cli', { dry_run: true, devices: [{ port: 23111, commands: preview.commands, dry_run: true }] }],
  ]) {
    await server.handleMessage({ id: 2, method: 'tools/call', params: { name, arguments: args } }, send)
    assert.equal(response.result.isError, true, name)
    const result = response.result.structuredContent
    assert.equal(result.ok, false)
    assert.equal(result.execution.stop_confirmed, true)
    assert.equal(result.execution.may_have_applied, false)
    assert.equal(result.execution.status, 'failed')
  }
  assert.deepEqual(await readdir(dir), [])
})

test('DSH registered body and tool CLI both reject silently ignored command assertions', async t => {
  const dir = await workspace(t)
  const args = { ...preview, commands: [{ cmd: 'display version', expct: 'VRP' }] }
  const registered = []
  apply({ tools: { register: tool => registered.push(tool) } }, Config({ registerSkill: false, injectPrompt: false, diagnosticLogging: false }))
  await assert.rejects(registered.find(tool => tool.name === 'ensp_cli').execute(args,
    { agent: { session: { header: { cwd: dir } } } }), /commands|unknown property/)
  const path = join(dir, 'args.json')
  await writeFile(path, JSON.stringify(args))
  const result = spawnSync(process.execPath, ['bin/ensp-fusion.mjs', 'call', 'ensp_cli', path, dir], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /commands|unknown property/)
})

test('JSON command files validate command fields after hydration and support a Windows BOM', async t => {
  const dir = await workspace(t)
  const { tools, exec } = createRegistry({ workspace: dir, overrides: { diagnosticLogging: false } })
  const cli = tools.find(t => t.name === 'ensp_cli')
  const args = { port: 2000, commands_file: 'commands.json', dry_run: true }
  await writeFile(join(dir, args.commands_file), JSON.stringify([{ cmd: 'display version', expct: 'VRP' }]))
  await assert.rejects(cli.handler(args, exec), /commands|unknown property/)
  await writeFile(join(dir, args.commands_file), '\uFEFF' + JSON.stringify([{ cmd: 'display version', expect: 'VRP' }]))
  assert.equal((await cli.handler(args, exec)).ok, true)
})
