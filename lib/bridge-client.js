/**
 * Transport for the elevated eNSP bridge.
 *
 * eNSP runs elevated, so nothing at the caller's integrity level can drive its
 * windows (UIPI drops PostMessage/SetWindowPos with ERROR_ACCESS_DENIED).  The
 * bridge is therefore started through ``launch.py`` + ShellExecuteW("runas").
 *
 * Two transports:
 *   job   - one elevated process per batch of steps (~0.3 s fixed cost, then
 *           1-70 ms per step).  Always available, no daemon to babysit.
 *   serve - one long-lived elevated process, newline-delimited JSON over
 *           loopback TCP (~0 ms fixed cost).  Used when it can be kept alive.
 */

import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { randomBytes, randomUUID } from 'node:crypto'
import { checkControl, remainingTime } from './execution-control.js'
import { resolveRuntime, runProcess } from './python-runtime.js'

export { discoverPythonCandidates, resolveRuntime, runProcess } from './python-runtime.js'

const controlOptions = opts => ({ control: opts?.operation?.control, signal: opts?.signal ?? opts?.operation?.signal, deadline: opts?.deadline ?? opts?.operation?.deadline })

const LAUNCH_TIMEOUT_MS = 30000

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const TASK_CAPACITY = 4096
const HISTORY_CAPACITY = 256
const HISTORY_TTL_MS = 600000
const RESIDENT_REQUEST_BYTES = 4 * 1024 * 1024
const RESIDENT_RESPONSE_BYTES = 16 * 1024 * 1024
const stopConfirmed = (id, status) => status?.task_id === id
  && status.stop_confirmed === true && status.uncertain !== true

async function readTaskFile(path, taskId) {
  try {
    const value = JSON.parse(await readFile(path, 'utf8'))
    return value?.task_id === taskId ? value : undefined
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function discardJob(ref) {
  await Promise.allSettled([ref.job, ref.result, ref.status, ref.cancel,
    ref.result + '.tmp', ref.status + '.tmp'].map(file => rm(file, { force: true })))
  await rmdir(ref.dir).catch(() => {})
}

export class Bridge {
  constructor(config, paths) {
    this.config = config
    this.paths = paths
    this.cache = {}
    this.serving = null
    this.starting = null
    this.tasks = new Map()
    this.history = new Map()
  }

  forOperation(operation) {
    if (!operation) return this
    const owner = this
    return new Proxy(this, { get(target, key) {
      if (key === 'steps' || key === 'request') return (value, opts = {}) => owner[key](value, { ...opts, operation })
      if (key === 'ping') return () => owner.ping({ operation })
      return Reflect.get(target, key, target)
    } })
  }

  addTask(taskId, ref) {
    if (this.tasks.size >= TASK_CAPACITY) throw new Error('bridge task reference capacity reached; inspect pending tasks')
    this.tasks.set(taskId, ref)
  }

  async releaseTask(taskId, ref, status) {
    if (this.tasks.get(taskId) !== ref) return
    this.tasks.delete(taskId)
    if (status) {
      const now = performance.now()
      for (const [id, record] of this.history) if (record.expires <= now) this.history.delete(id)
      if (this.history.size >= HISTORY_CAPACITY) this.history.delete(this.history.keys().next().value)
      const { state, may_have_applied, ok, pid } = status
      this.history.set(taskId, { expires: now + HISTORY_TTL_MS,
        status: { task_id: taskId, state, may_have_applied, ok, pid, stop_confirmed: true } })
    }
    if (ref.transport === 'job') await discardJob(ref)
  }

  async queryTask(taskId) {
    const record = this.history.get(taskId)
    if (record?.expires > performance.now()) return record.status
    if (record) this.history.delete(taskId)
    const unknown = { task_id: taskId, state: 'unknown', stop_confirmed: false }
    const ref = this.tasks.get(taskId)
    if (!ref) return unknown
    let status
    try {
      status = ref.transport === 'job'
        ? await readTaskFile(ref.result, taskId) ?? await readTaskFile(ref.status, taskId)
        : await this.requestTo(ref.info, { op: 'task_status', task_id: taskId },
          { timeoutMs: 500, invalidateOnError: false })
    } catch {
      // Unreadable evidence and unavailable residents leave the stop unknown.
    }
    if (status?.task_id !== taskId) status = unknown
    // A job publishes the result last. A terminal status file alone is useful
    // for inspection, but cannot authorize deleting the job directory yet.
    if (ref.transport === 'job') {
      status = { ...status, status_path: ref.status, result_path: ref.result }
    }
    if (ref.retained && stopConfirmed(taskId, status)) {
      const final = ref.transport === 'job' ? await readTaskFile(ref.result, taskId).catch(() => undefined) : status
      if (stopConfirmed(taskId, final)) {
        await this.releaseTask(taskId, ref, final)
        return this.history.get(taskId)?.status ?? status
      }
    }
    return status
  }

  async runtime(options) {
    return resolveRuntime(this.config, this.cache, options)
  }

  async workDir() {
    this.cache.dir ??= mkdtemp(join(tmpdir(), 'dsh-ensp-'))
    return this.cache.dir
  }

  /** Launch the bridge elevated and wait for the job result file. */
  async runJob(steps, { timeoutMs, stopOnError = false, operation, signal, deadline } = {}) {
    const options = controlOptions({ operation, signal, deadline })
    checkControl(options)
    const runtime = await this.runtime(options)
    checkControl(options)
    const budget = remainingTime(options, Number(timeoutMs ?? this.config.timeoutMs ?? 180000))
    if (!Number.isFinite(budget) || budget <= 0) throw new Error('bridge timeout must be positive')
    const end = performance.now() + budget
    const taskId = randomUUID()
    const dir = await mkdtemp(join(tmpdir(), 'dsh-ensp-job-'))
    const ref = { transport: 'job', dir, job: join(dir, 'job.json'), result: join(dir, 'result.json'),
      status: join(dir, 'status.json'), cancel: join(dir, 'cancel.json') }
    let launched = false, final, token
    let cancelWrite
    const cancel = () => { cancelWrite ??= writeFile(ref.cancel, JSON.stringify({ task_id: taskId }), { flag: 'wx', mode: 0o600 }).catch(() => {}) }
    let cancelledAt
    try {
      this.addTask(taskId, ref)
      await writeFile(ref.job, JSON.stringify({ steps, result: ref.result, stop_on_error: stopOnError, operation_id: operation?.id,
        task_id: taskId, cancel_path: ref.cancel, timeout_ms: budget, status: ref.status }), { flag: 'wx', mode: 0o600 })
      await operation?.event('dispatched', { phase: 'bridge-job', count: steps.length })
      const launchBudget = remainingTime(options, Math.min(20000, end - performance.now()))
      token = options.control?.dispatch()
      options.signal?.addEventListener('abort', cancel, { once: true })
      launched = true
      const loader = await runProcess(runtime.python, [
        this.paths.launch, '--bridge', this.paths.bridge, '--python', runtime.pythonw, '--job', ref.job,
      ], { timeoutMs: launchBudget, signal: options.signal })
      // The launcher exits 1 with the Windows return code if ShellExecute
      // refused to create a process. A timeout during UAC has unknown delivery.
      const launchCode = loader.stdout.trim()
      if (loader.spawnFailed || (loader.code === 1 && /^\d+$/u.test(launchCode) && Number(launchCode) <= 32)) {
        launched = false
        options.control?.observe(token)
        throw new Error(`dsh-ensp: could not start the elevated bridge: ${launchCode || loader.stderr.trim()}`)
      }
      if (loader.code !== 0) cancel()
      while (true) {
        final = await readTaskFile(ref.result, taskId)
        if (final) {
          if (stopConfirmed(taskId, final)) options.control?.observe(token)
          else options.control?.unconfirmed()
          await operation?.event('observed', { phase: 'bridge-job', pid: final.pid })
          return final
        }
        const now = performance.now()
        if (loader.code !== 0 || options.signal?.aborted || now >= end) {
          cancel()
          cancelledAt ??= now
          if (now - cancelledAt >= 2000) break
        }
        await sleep(25)
      }
      throw new Error(`dsh-ensp: bridge batch timed out after ${budget} ms`)
    } finally {
      options.signal?.removeEventListener('abort', cancel)
      if (launched && !final) cancel()
      await cancelWrite
      if (!launched || stopConfirmed(taskId, final)) {
        if (this.tasks.has(taskId)) await this.releaseTask(taskId, ref, options.signal?.aborted ? final : undefined)
        else await discardJob(ref)
        if (options.signal?.aborted && final) options.control?.task({ task_id: taskId, transport: 'job' })
      } else {
        ref.retained = true
        options.control?.task({ task_id: taskId, transport: 'job', status_path: ref.status, result_path: ref.result })
        options.control?.unconfirmed()
      }
    }
  }

  /** One request/response over the resident bridge socket. */
  async request(payload, opts = {}) {
    const options = controlOptions(opts)
    checkControl(options)
    const info = await this.ensureServing()
    checkControl(options)
    return this.requestTo(info, payload, { ...opts, signal: options.signal,
      timeoutMs: remainingTime(options, opts.timeoutMs ?? 120000) })
  }

  /** Talk to a specific resident, including before it has passed readiness. */
  async requestTo(info, payload, { timeoutMs = 120000, signal, onSent, invalidateOnError = true } = {}) {
    signal?.throwIfAborted()
    const message = `${JSON.stringify({ ...payload, token: info.token })}\n`
    if (Buffer.byteLength(message) - 1 > RESIDENT_REQUEST_BYTES) throw new Error('resident bridge request exceeds byte limit')
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port: info.port })
      const chunks = []
      let bytes = 0
      let settled = false
      const finish = (error, response) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancelled)
        socket.destroy()
        if (error) {
          if (invalidateOnError && error.kind !== 'cancelled') info.healthy = false
          reject(error)
        } else {
          resolve(response)
        }
      }
      const timer = setTimeout(() => {
        finish(new Error('dsh-ensp: resident bridge request timed out'))
      }, timeoutMs)
      const cancelled = () => finish(Object.assign(new Error('resident request cancelled; task stop requires confirmation'), { kind: 'cancelled' }))
      signal?.addEventListener('abort', cancelled, { once: true })
      socket.on('connect', () => {
        if (signal?.aborted) { cancelled(); return }
        try {
          onSent?.()
          socket.write(message)
        } catch (error) { finish(error) }
      })
      socket.on('data', (chunk) => {
        const index = chunk.indexOf(10)
        const part = index === -1 ? chunk : chunk.subarray(0, index)
        bytes += part.length
        if (bytes > RESIDENT_RESPONSE_BYTES) {
          finish(new Error('resident bridge response exceeds byte limit'))
          return
        }
        chunks.push(part)
        if (index === -1) return
        try {
          finish(null, JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')))
        } catch (error) {
          finish(error)
        }
      })
      socket.on('error', (error) => finish(error))
      const closed = () => finish(new Error('dsh-ensp: resident bridge socket closed before a complete response'))
      socket.on('end', closed)
      socket.on('close', closed)
    })
  }

  /** Start one resident process; separate from readiness for offline injection. */
  async launchResident() {
    const runtime = await this.runtime()
    const dir = await this.workDir()
    const port = 20000 + Math.floor(Math.random() * 20000)
    const token = randomBytes(32).toString('hex')
    const logPath = join(dir, 'bridge.log')
    const started = await runProcess(runtime.python, [
      this.paths.launch, '--bridge', this.paths.bridge, '--python', runtime.pythonw,
      '--args', `--port ${port} --token ${token} --log "${logPath}"`,
    ], { timeoutMs: 20000 })
    if (started.code !== 0) throw new Error('dsh-ensp: could not start the resident bridge')
    return { port, token, logPath, healthy: false }
  }

  async ensureServing() {
    if (this.starting) return this.starting
    if (this.serving?.healthy) return this.serving
    this.starting = (async () => {
      const info = await this.launchResident()
      this.serving = info
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await sleep(100)
        try {
          const pong = await this.requestTo(info, { op: 'ping' }, { timeoutMs: 2000 })
          if (pong?.ok && pong.batch_protocol === 1) {
            info.healthy = true
            info.info = pong
            return info
          }
        } catch {
          // not up yet
        }
      }
      throw new Error(`dsh-ensp: resident bridge did not answer on port ${info.port}`)
    })()
    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }

  /** Use the configured transport; auto can fall back before any step is attempted. */
  async steps(steps, opts = {}) {
    const options = controlOptions(opts)
    checkControl(options)
    const mode = this.config.mode ?? 'auto'
    if (mode === 'job') return this.runJob(steps, opts)
    if (!steps.length) return { ok: true, steps: [], transport: 'serve' }
    const startup = this.ensureServing()
    let info
    try {
      // A cancelled waiter must not cancel startup shared by other callers.
      info = options.signal ? await new Promise((resolve, reject) => {
        const abort = () => { cleanup(); reject(options.control?.error() ?? options.signal.reason) }
        const cleanup = () => options.signal.removeEventListener('abort', abort)
        options.signal.addEventListener('abort', abort, { once: true })
        startup.then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
        if (options.signal.aborted) abort()
      }) : await startup
    } catch (error) {
      if (mode === 'serve' || options.signal?.aborted) throw error
      return this.runJob(steps, opts)
    }
    checkControl(options)
    const taskId = randomUUID()
    const ref = { transport: 'serve', info }
    this.addTask(taskId, ref)
    let sent = false, token
    const confirmed = status => stopConfirmed(taskId, status)
    let payload
    try {
      await opts.operation?.event('dispatched', { phase: 'bridge-resident', count: steps.length })
      const budget = remainingTime(options, opts.timeoutMs ?? this.config.timeoutMs ?? 180000)
      payload = await this.requestTo(info, { op: 'batch', steps, stop_on_error: opts.stopOnError === true,
        operation_id: opts.operation?.id, task_id: taskId, timeout_ms: budget },
      { timeoutMs: budget, signal: options.signal, onSent: () => {
        checkControl(options)
        token = options.control?.dispatch()
        sent = true
      } })
      if (!confirmed(payload) || !Array.isArray(payload.steps) || payload.steps.length > steps.length
          || (payload.ok === true && payload.steps.length !== steps.length)) {
        throw new Error('resident batch reply has no confirmed matching result; inspect task state before retrying')
      }
      options.control?.observe(token)
      await this.releaseTask(taskId, ref, options.signal?.aborted ? payload : undefined)
    } catch (error) {
      if (!sent) this.tasks.delete(taskId)
      else {
        options.control?.task({ task_id: taskId, transport: 'serve', port: info.port })
        let status
        const end = performance.now() + 2000
        try {
          status = await this.requestTo(info, { op: 'cancel_task', task_id: taskId }, { timeoutMs: 500, invalidateOnError: false })
          while (!confirmed(status) && performance.now() < end) {
            await sleep(50)
            status = await this.queryTask(taskId)
          }
        } catch { /* Keep the task reference when the resident cannot confirm a stop. */ }
        if (confirmed(status)) {
          options.control?.observe(token)
          await this.releaseTask(taskId, ref, status)
        } else {
          ref.retained = true
          options.control?.unconfirmed()
        }
      }
      throw error
    }
    await opts.operation?.event('observed', { phase: 'bridge-resident', count: payload.steps.length })
    const results = payload.steps.map((row, index) => ({ ...row, index, op: steps[index].op }))
    if (results.some(row => row.op === 'exit' && row.ok) && this.serving === info) this.serving = null
    return { ok: payload.ok === true && results.every(row => row.ok === true), steps: results,
      ...(payload.error ? { error: payload.error } : {}), transport: 'serve' }
  }

  async ping(opts = {}) {
    try {
      const result = await this.steps([{ op: 'ping' }], { ...opts, timeoutMs: 30000 })
      return { available: true, ...result.steps[0], transport: result.transport ?? 'job' }
    } catch (error) {
      return { available: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
}

export { LAUNCH_TIMEOUT_MS }
