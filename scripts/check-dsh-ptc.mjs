import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// The real DSH PTC registry supplies the projected SDK, nested dispatch and
// event format. Use an in-memory program driver instead of evaluating model
// code or requiring a configured model, persisted session or shell.
export async function verifyPtc(ctx, host, ToolStep, cwd, original, names) {
  const { PtcToolRegistry } = await host('dsh-tool-registry-ptc')
  const events = []
  const agent = { ctx, session: {
    id: 'isolated-host-check', header: { cwd: original },
    append(type, data) { events.push({ type, data }) },
  } }
  const runtime = {
    language: 'typescript', programFormat: 'function-body', retainsState: false,
    timeout: { defaultMs: 60000, maxMs: 60000 },
    resolve: request => ({ ...request, timeoutMs: 60000 }),
    async release() {},
    async run({ bindings, cwd: programCwd }) {
      assert.equal(programCwd, cwd)
      const tools = bindings.find(b => b.global === 'tools').functions
      assert.deepEqual(Object.keys(tools).sort(), names)
      const text = await tools.ensp_ref({ path: 'active.txt' })
      assert.equal(text.value.preview, 'active project')
      await assert.rejects(tools.ensp_project({ action: 'inspect', topology_path: 'host.topo' }), /operation_id=/u)
      return { output: [{ type: 'text', text: 'PTC calls completed' }] }
    },
  }
  const registry = new PtcToolRegistry(ctx, { name: 'run_code', runtime })
  const unmount = registry.mountRoot()
  try {
    const toolStep = ToolStep.capture(ctx.tools, agent)
    assert.deepEqual(toolStep.declarations.map(tool => tool.name), ['run_code'])
    const sdk = registry.renderSdk(toolStep)
    const signatures = Array.from(sdk.matchAll(/^tools\.(ensp_\w+):\s*\(args:/gmu), match => match[1])
    assert.deepEqual(signatures.sort(), names, 'all PTC bindings must have TypeScript signatures')
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'host-ptc', name: 'run_code',
        arguments: JSON.stringify({ code: '/* in-memory driver */', description: 'Verify local eNSP bindings' }) }],
      agent, toolStep, signal: new AbortController().signal,
    })
    const result = batch.results[0].result
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.deepEqual(result.value.logs, ['PTC calls completed'])
    const dispatches = events.filter(event => event.type === 'tool/ptc-dispatch')
    assert.equal(dispatches.length, 2)
    const [read, failed] = dispatches.map(event => event.data)
    assert.equal(read.isError, false)
    assert.equal(failed.isError, true)
    assert.equal(failed.error.code, 'ENSP_OPERATION_FAILED')
    assert.notEqual(read.subCallId, failed.subCallId)
    for (const event of [read, failed]) {
      const evidence = JSON.parse(event.content[0].text)
      assert.equal(evidence.execution.call_id, event.subCallId)
    }
    await writeFile(join(cwd, 'ptc.jsonl'), events.map(row => JSON.stringify(row)).join('\n') + '\n')
    return failed.subCallId
  } finally {
    unmount()
  }
}

export async function checkPtcExport(call, cwd, id) {
  const exported = await call('ensp_logexport', { source: 'ptc.jsonl', destination: 'ptc-evidence.json', call_id: id })
  assert.equal(exported.isError, false, JSON.stringify(exported))
  const data = JSON.parse(await readFile(join(cwd, 'ptc-evidence.json'), 'utf8'))
  assert.equal(data.structuredResults, 1)
  const actual = data.results.find(row => row.result != null)
  assert.equal(actual.call_id, id)
  assert.equal(actual.isError, true)
  assert.equal(actual.result.execution.tool, 'ensp_project')
}
