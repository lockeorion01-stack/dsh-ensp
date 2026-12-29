import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportSanitizedLog } from '../lib/log-export.js'

async function fixture(t, rows) {
  const root = await mkdtemp(join(tmpdir(), 'ensp-dsh-evidence-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'source.jsonl')
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n'))
  let index = 0
  return async selector => {
    const out = join(root, 'export-' + (++index) + '.json')
    await exportSanitizedLog(path, out, selector)
    return readFile(out, 'utf8')
  }
}

test('native DSH failure before plugin dispatch retains call metadata and host error, with no manufactured result', async t => {
  const id = 'call-7'
  const exported = await fixture(t, [
    { type: 'tool/call', data: { callId: id, name: 'ensp_doc', arguments: JSON.stringify({
      credentials: [{ item: 'example', value: 'table-secret' }], notes: ['echo table-secret'],
    }) } },
    { type: 'tool/result', data: { message: { toolCallId: id + '0', content: ['unrelated'] } } },
    { type: 'tool/result', data: { message: { toolCallId: id, isError: true, content: [{ type: 'text', text: 'rejected table-secret' }] },
      error: { code: 'INVALID_ARGS' } } },
  ])
  const text = await exported({ callId: id })
  assert.doesNotMatch(text, /table-secret|unrelated/)
  const data = JSON.parse(text)
  assert.equal(data.matchedRecords, 2)
  assert.equal(data.structuredResults, 0)
  assert.equal(data.results.length, 1)
  assert.equal(data.results[0].tool, 'ensp_doc')
  assert.equal(data.results[0].isError, true)
  assert.equal(data.results[0].error.code, 'INVALID_ARGS')
  assert.equal(data.results[0].content[0].text, 'rejected [REDACTED]')
  assert.equal(data.results[0].result, null)
  await assert.rejects(exported({ callId: 'call-' }), /no exact/)
})

test('native and PTC exports ignore JSON evidence echoed in tool arguments and retain real response once', async t => {
  const id = 'native-2'
  const actual = { ok: true, execution: { status: 'success', tool: 'ensp_ref', operation_id: 'real', call_id: id } }
  const fake = { ...actual, execution: { ...actual.execution, operation_id: 'echo' } }
  const exported = await fixture(t, [
    { type: 'tool/call', data: { callId: id, name: 'ensp_ref', arguments: JSON.stringify({ data: fake }) } },
    { type: 'tool/ptc-dispatch', data: { subCallId: 'another', arguments: fake, content: [] } },
    { type: 'tool/result', data: { message: { toolCallId: id, isError: false, content: [{ type: 'text', text: JSON.stringify(actual) }] } } },
  ])
  const result = JSON.parse(await exported({ callId: id }))
  assert.equal(result.matchedRecords, 2)
  assert.deepEqual(result.results.map(row => row.operation_id), ['real'])
  assert.equal(result.structuredResults, 1)
  assert.equal(JSON.parse(await exported({ operationId: 'real' })).matchedRecords, 1)
  await assert.rejects(exported({ operationId: 'echo' }), /no exact/)
})

test('credential table values are masked in full session exports, including earlier echoes', async t => {
  const exported = await fixture(t, [
    { type: 'assistant/message', data: { content: ['sample-only-key'] } },
    { type: 'tool/ptc-dispatch-start', data: { subCallId: 'x', arguments: { credentials: [
      { item: 'operator', value: 'sample-only-key' }, { item: 'number', value: 741852 },
    ] } } },
  ])
  const dump = await exported()
  assert.doesNotMatch(dump, /sample-only-key|741852/)
  assert.match(dump, /operator/)
  assert.match(dump, /REDACTED/)
})
