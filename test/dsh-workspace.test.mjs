import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, Config } from '../index.js'
import { createRegistry } from '../mcp/server.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ensp-dsh-workspace-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const origin = join(root, 'origin'), active = join(root, 'active')
  for (const folder of [origin, active]) {
    await mkdir(folder)
    await writeFile(join(folder, 'project.txt'), folder === active ? 'current' : 'original')
  }
  const tools = new Map()
  const session = { header: Object.freeze({ cwd: origin }) }
  const state = { cwd: active, reads: 0, host: undefined }
  const service = {
    get(current) {
      assert.equal(current, session)
      ++state.reads
      return state.cwd
    },
    host() { return state.host },
  }
  const ctx = { get: key => key === 'workingDirectory' ? service : undefined,
    tools: { register: tool => tools.set(tool.name, tool) } }
  apply(ctx, Config({ registerSkill: false, injectPrompt: false, diagnosticLogging: false }))
  const call = (name, args, exec = {}) => tools.get(name).execute(args, { agent: { session }, ...exec })
  return { origin, active, session, state, service, call }
}

const build = { output_path: 'sample.topo', devices: [{ name: 'R1', model: 'AR2220' }] }

test('DSH changes the active workspace between calls without changing the original session header', async t => {
  const { origin, active, session, state, call } = await fixture(t)
  assert.equal((await call('ensp_ref', { path: 'project.txt' })).preview, 'current')
  assert.equal((await call('ensp_build', build)).ok, true)
  assert.ok((await readFile(join(active, 'sample.topo'))).length > 0)
  assert.deepEqual(await readdir(origin), ['project.txt'])
  assert.equal((await call('ensp_build', { ...build, output_path: join(origin, 'other.topo') })).ok, false)
  await assert.rejects(call('ensp_ref', { path: join(origin, 'project.txt') }), /workspace/)
  state.cwd = origin
  assert.equal((await call('ensp_ref', { path: 'project.txt' })).preview, 'original')
  assert.equal(session.header.cwd, origin)
})

test('one call uses one committed root for file-backed commands and evidence export', async t => {
  const { origin, active, service, call } = await fixture(t)
  await writeFile(join(active, 'commands.json'), JSON.stringify(['display clock']))
  const batch = await call('ensp_cli', { dry_run: true, port: 24113, commands_file: 'commands.json' })
  assert.deepEqual(batch.preview[0].commands, ['display clock'])
  await writeFile(join(active, 'session.jsonl'), '{"type":"note","data":{"text":"synthetic"}}\n')
  let reads = 0
  service.get = () => ++reads === 1 ? active : origin
  const result = await call('ensp_logexport', { source: 'session.jsonl', destination: 'evidence.jsonl' })
  assert.equal(result.ok, true, result.error)
  assert.equal(reads, 1)
  assert.ok((await readdir(active)).includes('evidence.jsonl'))
  assert.deepEqual(await readdir(origin), ['project.txt'])
})

test('invalid or non-local DSH workspace fails before dispatch without falling back to the original', async t => {
  const { origin, active, state, call } = await fixture(t)
  for (const cwd of [undefined, null, '', '../active', 123]) {
    state.cwd = cwd
    await assert.rejects(call('ensp_build', build), error => error.execution?.may_have_applied === false &&
      error.execution.status === 'failed' && /working directory/i.test(error.message))
  }
  state.cwd = active
  state.host = { id: 'other', cwd: origin }
  await assert.rejects(call('ensp_build', build), /local/i)
  state.host = undefined
  await assert.rejects(call('ensp_build', build, { host: { id: 'other' } }), /local/i)
  assert.deepEqual(await readdir(origin), ['project.txt'])
  assert.deepEqual(await readdir(active), ['project.txt'])
})

test('MCP and standalone callers retain their explicit workspace without DSH directory services', async t => {
  const { origin, active } = await fixture(t)
  for (const workspace of [origin, active]) {
    const { exec, tools } = createRegistry({ workspace, overrides: { diagnosticLogging: false } })
    const result = await tools.find(tool => tool.name === 'ensp_ref').handler({ path: 'project.txt' }, exec)
    assert.equal(result.out, join(workspace, 'project.txt'))
  }
})
