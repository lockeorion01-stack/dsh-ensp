import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAcceptance, validateAcceptancePlan, acceptancePlanHash, expandAcceptanceReferences } from '../lib/acceptance-runner.js'
import { recoverAcceptance } from '../lib/acceptance-recovery.js'

const tools = ['ensp_cli', 'probe']
const change = { name: 'change', tool: 'ensp_cli', args: { port: 2000, commands: ['display version'] },
  cleanup: { tool: 'ensp_cli', args: { recover_from: 'journal/manifest.json', save: false } } }
const plan = (...steps) => ({ version: 1, deadline_ms: 10000, steps })
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ensp-ledger-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const read = async (dir, file = 'summary.json') => JSON.parse(await readFile(join(dir, file), 'utf8'))
const probe = { name: 'source', tool: 'probe', args: {} }

test('short credentials cannot corrupt audit keys used to locate cleanup and verify the plan', async t => {
  const step = structuredClone(change)
  step.args.password = 'a'
  const spec = plan(step)
  const result = await runAcceptance({ tools, plan: spec, outputRoot: await temp(t), execute: async () => ({ ok: true }) })
  const state = await read(result.run_dir)
  assert.equal(state.plan_sha256, acceptancePlanHash(spec))
  assert.equal(state.armed[0].name, 'change')
  assert.equal(state.plan.steps[0].args.password, '[REDACTED]')
  await recoverAcceptance({ runDir: result.run_dir, plan: spec, execute: async () => assert.fail('must not replay cleanup') })
})

test('reject invalid identifiers and Windows evidence collisions before dispatch', () => {
  for (const bad of [null, { ...probe, name: undefined }, { ...probe, name: false }, { ...probe, name: null },
    { ...probe, cleanup: false }, { ...probe, name: 'CHANGE' }, { ...probe, name: 'cleanup-change' }]) {
    assert.throws(() => validateAcceptancePlan(plan(change, bad), tools), /name|action|cleanup/i)
  }
  assert.throws(() => validateAcceptancePlan(plan({ ...probe, name: 'cleanup-Change' }, change), tools), /name/i)
  assert.throws(() => expandAcceptanceReferences('${steps.constructor.name}', { steps: {} }), /Unresolved/)
  assert.equal(expandAcceptanceReferences('${steps.constructor.name}', { steps: { constructor: { name: 'valid' } } }), 'valid')
})

test('failed expansion and failed expanded argument validation leave no cleanup armed', async t => {
  const outputRoot = await temp(t)
  for (const field of ['missing', 'bad']) {
    const calls = []
    const result = await runAcceptance({ tools, outputRoot, plan: plan(probe,
      { ...change, args: { ...change.args, port: '${steps.source.' + field + '}' } }),
      validate: (name, args) => { if (typeof args.port === 'string') throw Error('expected integer') },
      execute: async name => { calls.push(name); return { ok: true, bad: 'wrong' } } })
    assert.deepEqual(calls, ['probe'])
    assert.equal(result.status, 'FAIL')
    assert.deepEqual((await read(result.run_dir)).armed, [])
    assert.match((await read(result.run_dir, 'change-1.json')).error, /Unresolved reference|expected integer/)
  }
})

test('broken event log before dispatch never triggers the pending rollback', async t => {
  const calls = []
  const result = await runAcceptance({ tools, outputRoot: await temp(t), plan: plan(probe, change),
    validate: async (name, args, { runDir }) => {
      if (name === 'ensp_cli') {
        await rm(join(runDir, 'events.jsonl'))
        await mkdir(join(runDir, 'events.jsonl'))
      }
    },
    execute: async name => { calls.push(name); return { ok: true } } })
  assert.deepEqual(calls, ['probe'])
  assert.equal(result.ok, false)
  assert.deepEqual((await read(result.run_dir)).armed, [])
})

test('explicit stop uncertainty outranks a successful envelope and report failure', async t => {
  const calls = []
  const result = await runAcceptance({ tools, outputRoot: await temp(t), plan: plan(change, probe),
    execute: async (name, args, { runDir }) => {
      calls.push(name)
      if (calls.length === 1) {
        await rm(join(runDir, 'report.md')); await mkdir(join(runDir, 'report.md'))
        return { ok: true, execution: { schema_version: 1, status: 'failed', stop_confirmed: false } }
      }
      return { ok: true }
    } })
  assert.deepEqual(calls, ['ensp_cli'])
  assert.equal(result.status, 'UNCONFIRMED')
  assert.equal(result.cleanup[0].status, 'SKIPPED_UNCONFIRMED')
  assert.equal((await read(result.run_dir)).stop_confirmed, false)
})

async function interrupted(t, spec, overrides = {}) {
  const runDir = await temp(t)
  const armed = spec.steps.map(step => ({ name: step.name, label: step.name + '-1' }))
  await writeFile(join(runDir, 'summary.json'), JSON.stringify({ status: 'CLEANUP_ERROR', armed,
    plan_sha256: acceptancePlanHash(spec), steps: [], cleanup: [], ...overrides }))
  return runDir
}

test('recovery refuses duplicate, reordered and invalid cleanup ledgers before any invocation', async t => {
  const spec = plan(change, { ...change, name: 'later' })
  const a = { name: 'change', label: 'change-1' }, b = { name: 'later', label: 'later-1' }
  for (const armed of [[a, a], [b, a], [null], [a, { ...b, label: 'wrong' }]]) {
    let calls = 0
    await assert.rejects(recoverAcceptance({ runDir: await interrupted(t, spec, { armed }), plan: spec,
      execute: async () => { calls++; return { ok: true } } }), /ledger/)
    assert.equal(calls, 0)
  }
})

test('dry run and inventory can never substitute for actual cleanup', async t => {
  for (const extra of [{ dry_run: true }, { list_changes: 'changes' }, { commands_file: 'other.json' }]) {
    const step = structuredClone(change)
    Object.assign(step.cleanup.args, extra)
    const spec = plan(step)
    assert.throws(() => validateAcceptancePlan(spec, tools), /cleanup|recover_from/i)
    await assert.rejects(recoverAcceptance({ runDir: await interrupted(t, spec), plan: spec,
      execute: async () => ({ ok: true }) }), /cleanup|recover_from/i)
  }
})

test('unconfirmed recovery is durable even when its evidence file cannot be written', async t => {
  const spec = plan(change)
  const runDir = await interrupted(t, spec)
  await assert.rejects(recoverAcceptance({ runDir, plan: spec, execute: async () => {
    const state = await read(runDir, 'cleanup-recovery.json')
    await mkdir(join(runDir, state.cleanup[0].evidence))
    return { ok: false, execution: { status: 'unconfirmed', stop_confirmed: false } }
  } }), /EEXIST|EISDIR|EPERM/)
  assert.equal((await read(runDir, 'cleanup-recovery.json')).stop_confirmed, false)
  await assert.rejects(recoverAcceptance({ runDir, plan: spec, execute: async () => assert.fail() }), /unconfirmed/)
})
