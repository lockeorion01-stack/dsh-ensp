import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRegistry } from '../mcp/server.js'
import { Bridge } from '../lib/bridge-client.js'

for (const state of ['visible', 'hidden', 'minimized', 'invalid']) {
  test(`device screenshot with explicit hwnd: ${state}`, async t => {
    const workspace = await mkdtemp(join(tmpdir(), 'ensp-shot-'))
    t.after(() => rm(workspace, { recursive: true, force: true }))
    const calls = []
    t.mock.method(Bridge.prototype, 'steps', async steps => {
      calls.push(...steps)
      return { steps: steps.map(s => s.op === 'info'
        ? { ok: state !== 'invalid', window: state === 'invalid' ? undefined : { hwnd: 123, visible: state !== 'hidden', minimized: state === 'minimized' } }
        : { ok: true, width: 640, height: 480, window: { hwnd: s.hwnd } }) }
    })
    const r = createRegistry({ workspace })
    const run = () => r.tools.find(t => t.name === 'ensp_shot').handler({ target: 'device', hwnd: 123, out: 'shot.png' }, r.exec)
    if (state === 'visible') {
      const result = await run()
      assert.equal(result.width, 640)
      assert.equal(calls.at(-1).hwnd, 123)
    } else {
      await assert.rejects(run, /invalid|visible/)
      assert.equal(calls.some(s => s.op === 'shot'), false)
    }
  })
}

test('capture prevalidates every read-only command before opening any console and reports failed batches', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'ensp-shot-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await copyFile(new URL('./fixtures/minimal.topo', import.meta.url), join(workspace, 'lab.topo'))
  const calls = []
  const failure = 'console activation failed'
  t.mock.method(Bridge.prototype, 'steps', async (steps, { stopOnError }) => {
    calls.push(steps)
    if (steps[0].op === 'ensp') return { ok: true, steps: [{ ok: true,
      windows: [{ pid: 42 }], devices: [{ pid: 42, title: 'SW1', client_size: [640, 480] }],
    }] }
    assert.equal(stopOnError, true)
    return { ok: false, steps: [{ op: 'activate', ok: false, error: failure }] }
  })
  const registry = createRegistry({ workspace })
  const tool = registry.tools.find(tool => tool.name === 'ensp_capture')
  const shot = { device: 'SW1', out: 'one.png', commands: ['display version'] }
  const run = shots => tool.handler({ topology_path: 'lab.topo', shots }, registry.exec)
  await assert.rejects(run([shot, { ...shot, out: 'two.png', commands: ['system-view'], force: true }]), /single read-only/u)
  assert.equal(calls.length, 0)
  const result = await run([shot])
  assert.equal(result.shots[0].ok, false)
  assert.equal(result.shots[0].error, failure)
  assert.equal(result.shots[0].typed, 0)
})
