import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { result, startStdio } from '../mcp/protocol.js'

const line = (id, method) => JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method }) + '\n'

test('stdio bounds queued requests and continues to accept control notifications', { timeout: 3000 }, async () => {
  const input = new PassThrough(), output = new PassThrough()
  let buffer = '', unblock, onBusy
  const blocked = new Promise(resolve => { unblock = resolve })
  const busy = new Promise(resolve => { onBusy = resolve })
  const calls = []
  output.on('data', chunk => {
    buffer += chunk.toString()
    if (buffer.includes('queue is full')) onBusy()
  })
  const { done } = startStdio({ input, output, maxQueued: 2, async onMessage(message, send) {
    calls.push(message.method)
    if (message.method === 'first') await blocked
    if (message.method === 'notifications/cancelled') { unblock(); return }
    send(result(message.id, {}))
  } })
  input.write(line(1, 'first') + line(2, 'second') + line(3, 'over capacity'))
  await busy
  input.end(line(undefined, 'notifications/cancelled'))
  await done
  assert.deepEqual(calls, ['first', 'notifications/cancelled', 'second'])
  const responses = buffer.trim().split('\n').map(JSON.parse)
  assert.equal(responses.find(row => row.id === 3).error.code, -32000)
  assert.equal(responses.filter(row => row.result).length, 2)
})

test('stdio discards an oversized frame and recovers at the next line', async () => {
  const input = new PassThrough(), output = new PassThrough()
  let buffer = ''
  output.on('data', chunk => { buffer += chunk.toString() })
  const { done } = startStdio({ input, output, maxFrameBytes: 100,
    onMessage: (message, send) => send(result(message.id, { method: message.method })),
  })
  input.write(' '.repeat(80))
  input.end(' '.repeat(40) + '\n' + line(1, '查询'))
  await done
  const responses = buffer.trim().split('\n').map(JSON.parse)
  assert.equal(responses[0].error.code, -32600)
  assert.deepEqual(responses[1], result(1, { method: '查询' }))
})
