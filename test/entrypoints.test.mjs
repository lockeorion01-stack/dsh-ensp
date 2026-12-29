import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as live from '../lib/live-preflight.js'

const invoke = (bin, ...args) => spawnSync(process.execPath, ['bin/' + bin + '.mjs', ...args], {encoding:'utf8', windowsHide:true, timeout:30000})

test('environment check rejects missing, duplicate and unknown options before launching a helper', () => {
  for (const args of [['--python'], ['--python','missing','--python','other'], ['--python','missing','--what','42']]) {
    const result = invoke('ensp-fusion-doctor', ...args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /option|argument/i)
    assert.doesNotMatch(result.stderr, /node:internal|at file:/)
    assert.equal(result.stdout, '')
  }
})

test('doctor and guarded live runner expose CLI usage without starting the GUI', () => {
  for (const bin of ['ensp-fusion-doctor','dsh-ensp-live']) {
    const result = invoke(bin,'--help')
    assert.equal(result.status, 0)
    assert.match(result.stdout, /--workspace/)
  }
  const missing = invoke('ensp-fusion-doctor','--python','missing-test-runtime','--vbox','missing','--ensp','.')
  assert.equal(missing.status, 1)
  const report = JSON.parse(missing.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.ensp.exists,false)
  assert.equal(report.python, null)
  assert(report.missing_packages.length > 0)
})

test('live verification rejects a junction before creating output parents outside the workspace', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ensp-live-inert-'))
  const outside = await mkdtemp(join(tmpdir(), 'ensp-live-other-'))
  t.after(() => rm(dir, {recursive:true,force:true}))
  t.after(() => rm(outside, {recursive:true,force:true}))
  await symlink(outside, join(dir, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = invoke('dsh-ensp-live','--workspace',dir,'--out','escape/nested/report.json','--topology','missing.topo')
  assert.equal(result.status,1)
  assert.match(result.stderr,/outside|escapes/)
  assert.deepEqual(await readdir(outside),[])
})

const ready = { ok:true, steps:[{op:'ping',ok:true,pong:true},{op:'ensp',ok:true,windows:[{}]}] }
test('live verification never issues stop_all while a prior action is unconfirmed', async () => {
  for (const thrown of [false,true]) {
    const seen = []
    const result = await live.runLiveVerification({ topology:'lab.topo', output:'report', call:async (_, args) => {
      const op = args.steps[0].op
      seen.push(op)
      if (op === 'ping') return ready
      const execution = {schema_version:1,status:'unconfirmed',stop_confirmed:false}
      if (thrown) throw Object.assign(Error('no response'), { execution })
      return {ok:false,execution}
    } })
    assert.equal(result.ok, false)
    assert.equal(result.errorCode, 'STOP_UNCONFIRMED')
    assert.deepEqual(seen,['ping','start_all'])
    assert.equal(result.stages.at(-1).result.execution.stop_confirmed, false)
  }
})

test('live verification cleans up on confirmed failure with a separate signal, retaining the original failure', async () => {
  const controller = new AbortController(), seen = []
  const result = await live.runLiveVerification({topology:'lab.topo',output:'report',signal:controller.signal,
    call:async (_, args, {signal}) => {
      const op = args.steps[0].op
      seen.push(op)
      if (op === 'ping') return ready
      if (op === 'start_all') { controller.abort(); return {ok:false,execution:{stop_confirmed:true,may_have_applied:true}} }
      assert.equal(signal?.aborted ?? false,false)
      return {ok:true}
    }})
  assert.equal(result.ok,false)
  assert.deepEqual(seen,['ping','start_all','stop_all'])
  assert.match(result.error,/start|cancel/i)
})

test('simulated live verification distinguishes optional business checks and failed shutdown', async () => {
  const run = (withPlan, stopOk) => live.runLiveVerification({topology:'lab.topo',output:'report',plan:withPlan?'plan.json':undefined,
    call:async (name, args) => {
      if (name==='ensp_labtest') return {ok:true, rows:[{status:'PASS'}]}
      if (args.steps[0].op==='ping') return ready
      return {ok:args.steps[0].op!=='stop_all'||stopOk}
    }})
  const noPlan = await run(false,true)
  assert.equal(noPlan.ok,true)
  assert.equal(noPlan.plan_passed,null)
  const stopFailed = await run(true,false)
  assert.equal(stopFailed.plan_passed,true)
  assert.equal(stopFailed.ok,false)
  assert.match(stopFailed.error,/stop/i)
})
