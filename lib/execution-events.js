import { mkdir, readdir, stat, open, unlink, appendFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'

const hostId = createHash('sha256').update(hostname()).digest('hex').slice(0, 16)
const ownedActive = /^([a-f\d-]+)\.([a-f\d]{16})\.(\d+)\.active\.jsonl$/u
const otherLog = /^([a-f\d-]+)\.(active|closed|interrupted)\.jsonl$/u

function ownerExited(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  try { process.kill(pid, 0) }
  catch (error) { return error.code === 'ESRCH' }
  return false
}

async function ignoreMissing(task) {
  try { return await task }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function measureLogs(root, operationBytes, retentionMs) {
  let total = 0, count = 0
  const entries = await readdir(root, { withFileTypes: true })
  const counted = new Set()
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const owner = ownedActive.exec(entry.name)
    const log = owner ?? otherLog.exec(entry.name)
    if (!log || counted.has(log[1])) continue
    const id = log[1]
    let path = join(root, entry.name)
    let active = Boolean(owner || log[2] === 'active')
    let info = await ignoreMissing(stat(path))
    if (info && owner?.[2] === hostId && ownerExited(Number(owner[3]))) {
      const archive = join(root, id + '.interrupted.jsonl')
      await ignoreMissing(rename(path, archive))
      path = archive
      active = false
      info = await ignoreMissing(stat(path))
    }
    if (!info && active) {
      // The writer or another allocator may have renamed the active log after
      // directory enumeration. Account for the actual terminal file once.
      for (const suffix of ['closed', 'interrupted']) {
        path = join(root, id + '.' + suffix + '.jsonl')
        info = await ignoreMissing(stat(path))
        if (info) break
      }
      active = false
    }
    if (!info) continue
    counted.add(id)
    if (!active && Date.now() - info.mtimeMs > retentionMs) {
      await ignoreMissing(unlink(path))
      continue
    }
    count++
    total += active ? Math.max(operationBytes, info.size) : info.size
  }
  return { total, count }
}

// A new file reserves its maximum size before counting the directory. All
// concurrent allocators see earlier reservations, with no global lock to strand.
export async function openExecutionLog(root, id, { maxBytes = 128 * 1024 * 1024, retentionMs = 7 * 86400000, operationBytes = 16384 } = {}) {
  if (typeof id !== 'string' || !/^[a-f\d-]{4,64}$/u.test(id)) throw Error('invalid diagnostic operation id')
  await mkdir(root, { recursive: true })
  const path = join(root, [id, hostId, process.pid, 'active.jsonl'].join('.'))
  const file = await open(path, 'wx', 0o600)
  try {
    await file.close()
    const { total, count } = await measureLogs(root, operationBytes, retentionMs)
    if (count > 8192) throw Error('diagnostic metadata file-count limit reached')
    if (total > maxBytes) throw Error('diagnostic metadata capacity reached')
  } catch (error) {
    await ignoreMissing(unlink(path))
    throw error
  }

  let bytes = 0, closing, queue = Promise.resolve()
  return {
    event(row) {
      if (closing) return Promise.reject(Error('execution log already closing'))
      const task = async () => {
        const text = JSON.stringify(row) + '\n'
        const size = Buffer.byteLength(text)
        const ceiling = row.type === 'finished' ? operationBytes : Math.max(0, operationBytes - 2048)
        if (bytes + size > ceiling) throw Error('operation metadata limit reached')
        await appendFile(path, text)
        bytes += size
      }
      const pending = queue.then(task)
      queue = pending.catch(() => {}) // A dropped event must not suppress the terminal record.
      return pending
    },
    close() {
      closing ??= queue.then(() => rename(path, join(root, id + '.closed.jsonl')))
      return closing
    },
  }
}
