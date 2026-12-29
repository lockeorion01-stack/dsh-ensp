import assert from 'node:assert/strict'
import { PassThrough, Writable } from 'node:stream'
import { createMcpServer } from '../mcp/server.js'
import test from 'node:test'
import { result, startStdio } from '../mcp/protocol.js'

const line = (id, method) => JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method }) + '\n'

test('stdout loss releases an outstanding write even when its callback never fires', { timeout: 3000 }, async () => {
  const input = new PassThrough()
  const output = new Writable({ write() { this.destroy() } })
  const calls = []
  const { done } = startStdio({ input, output,
    onMessage: (message, send) => send(result(message.id, {})),
    onClosing: () => calls.push('cancel'),
    onClose: () => calls.push('closed'),
  })
  input.write(line(1, 'ping'))
  await done
  assert.deepEqual(calls, ['cancel', 'closed'])
  assert.equal(output.listenerCount('close'), 0)
  assert.equal(output.listenerCount('error'), 0)
})

test('malformed method arguments cannot break error reporting or reserve an active request', async () => {
  const server = createMcpServer({quiet:true})
  const sent = []
  for (const method of ['tools/call', 'prompts/get']) {
    await server.handleMessage({ id: 1, method, params: {name:{toString:42}} }, response => sent.push(response))
    assert.equal(sent.at(-1).error.code,-32602)
    assert.equal(server.activeRequestCount(),0)
  }
  await server.handleMessage({ id:2, method:'ping' }, response => sent.push(response))
  assert.deepEqual(sent.at(-1).result,{})
})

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
