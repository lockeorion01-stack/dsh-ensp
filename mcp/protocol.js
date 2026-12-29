// Newline-delimited JSON-RPC 2.0 on stdio. Keep client input and queued work
// bounded while allowing cancellation notifications to bypass the action queue.
import { once } from 'node:events'

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]

const REQUEST_BYTES = 4 * 1024 * 1024
const RESPONSE_BYTES = 32 * 1024 * 1024
const QUEUE_LIMIT = 64
const QUEUE_BYTES = 16 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const validId = id => (typeof id === 'string' && id.length <= 1024) || Number.isSafeInteger(id)

export function startStdio({ onMessage, onClose, onError, onQueued, onClosing,
  input = process.stdin, output = process.stdout, maxFrameBytes = REQUEST_BYTES, maxQueued = QUEUE_LIMIT }) {
  let queue = Promise.resolve()
  let pending = 0
  let pendingBytes = 0
  let writeFailed = false
  let lastWrite = Promise.resolve()
  let releaseWriter
  const writerClosed = new Promise(resolve => { releaseWriter = resolve })
  const onWriteFailure = () => {
    if (writeFailed) return
    writeFailed = true
    releaseWriter()
    input.destroy()
  }
  const send = payload => {
    if (writeFailed || output.destroyed) return onWriteFailure()
    let json = JSON.stringify(payload)
    if (Buffer.byteLength(json) > RESPONSE_BYTES) {
      json = JSON.stringify(errorMessage(payload.id ?? null, -32000, 'response exceeds the stdio byte limit'))
    }
    lastWrite = new Promise(resolve => {
      try { output.write(json + '\n', resolve) }
      catch (error) { onWriteFailure(); onError?.(error); resolve() }
    })
  }
  output.on('error', onWriteFailure)
  output.once('close', onWriteFailure)

  const receive = buffer => {
    let message
    try {
      const line = decoder.decode(buffer).trim()
      if (!line) return
      message = JSON.parse(line)
    } catch {
      send(errorMessage(null, -32700, 'invalid JSON'))
      return
    }
    const id = validId(message?.id) ? message.id : null
    if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
        || !message.method || (Object.hasOwn(message, 'id') && id === null)) {
      send(errorMessage(id, -32600, 'invalid JSON-RPC request'))
      return
    }
    if (message.params !== undefined && !object(message.params)) {
      if (id !== null) send(errorMessage(id, -32602, 'params must be an object'))
      return
    }
    const handle = async ticket => {
      try { await onMessage(message, send, ticket) }
      catch (error) {
        onError?.(error)
        if (id !== null) send(errorMessage(id, -32603, 'internal error'))
      }
    }
    if (id === null && message.method === 'notifications/cancelled') {
      void handle()
      return
    }
    if (pending >= maxQueued || pendingBytes + buffer.length > QUEUE_BYTES) {
      if (id !== null) send(errorMessage(id, -32000, 'MCP request queue is full'))
      return
    }
    const ticket = onQueued?.(message)
    if (ticket?.error) {
      send(errorMessage(id, -32602, ticket.error))
      return
    }
    pending++
    const frameBytes = buffer.length
    pendingBytes += frameBytes
    queue = queue.then(async () => {
      try { await handle(ticket) }
      finally {
        await waitForOutput(output)
        pending--
        pendingBytes -= frameBytes
      }
    })
  }

  // An async iterator lets the input stream apply backpressure while stdout is
  // full. A too-large line is discarded through the next newline.
  const done = (async () => {
    let frame = Buffer.alloc(0), bytes = 0, oversized = false
    try {
      for await (const raw of input) {
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
        for (let offset = 0; offset < chunk.length;) {
          const newline = chunk.indexOf(10, offset)
          const part = chunk.subarray(offset, newline < 0 ? chunk.length : newline)
          offset = newline < 0 ? chunk.length : newline + 1
          if (!oversized) {
            const size = bytes + part.length
            if (size > maxFrameBytes) {
              oversized = true
              send(errorMessage(null, -32600, 'request exceeds the stdio byte limit'))
            } else {
              if (size > frame.length) {
                const grown = Buffer.allocUnsafe(Math.min(maxFrameBytes, Math.max(size, 4096, frame.length * 2)))
                frame.copy(grown, 0, 0, bytes)
                frame = grown
              }
              part.copy(frame, bytes)
              bytes = size
            }
          }
          if (newline >= 0) {
            if (!oversized) receive(frame.subarray(0, bytes))
            bytes = 0
            oversized = false
          }
          if (writeFailed) break
          if (output.writableNeedDrain) await waitForOutput(output)
        }
        if (writeFailed) break
      }
      if (!writeFailed && !oversized && bytes) receive(frame.subarray(0, bytes))
    } catch (error) {
      if (!writeFailed) onError?.(error)
    } finally {
      onClosing?.()
      await queue
      // Some streams close without completing the pending write callback.
      await Promise.race([lastWrite, writerClosed])
      output.removeListener('error', onWriteFailure)
      output.removeListener('close', onWriteFailure)
      onClose?.()
    }
  })()
  return { send, done }
}

function waitForOutput(output) {
  if (output.destroyed || !output.writableNeedDrain) return Promise.resolve()
  const controller = new AbortController()
  const options = { signal: controller.signal }
  return Promise.race([
    once(output, 'drain', options), once(output, 'close', options),
  ]).catch(() => {}).finally(() => controller.abort())
}

export function result(id, value) {
  return { jsonrpc: '2.0', id, result: value }
}

export function errorMessage(id, code, message, data) {
  const error = { code, message }
  if (data !== undefined) error.data = data
  return { jsonrpc: '2.0', id, error }
}
