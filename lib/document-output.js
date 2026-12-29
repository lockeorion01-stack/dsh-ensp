import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { createRedactor } from './redaction.js'

const identity = info => `${info.dev}:${info.ino}`
const fileId = async path => identity(await stat(path, { bigint: true }))

async function destination(path) {
  try {
    const info = await lstat(path, { bigint: true })
    if (!info.isFile()) throw new Error(`output must be a regular file: ${path}`)
    return info
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

// The builder never sees a final path. Keep backups on the destination volume
// until both copies are installed. Never discard an unrestored original.
export async function publishDocuments(outputs, inputs, overwrite, build, check) {
  const sources = new Set(await Promise.all(inputs.map(fileId)))
  const targets = []
  for (const out of outputs) {
    const existing = await destination(out)
    if (existing && sources.has(identity(existing))) throw new Error(`output aliases an input file: ${out}`)
    if (existing && !overwrite) throw new Error(`output already exists: ${out} (use allow_overwrite to replace it)`)
    targets.push({ out, existing })
  }
  const dir = dirname(outputs[0])
  await mkdir(dir, { recursive: true })
  const work = await mkdtemp(join(dir, '.ensp-doc-'))
  let retain = false
  const installed = []
  try {
    const staged = targets.map(({ out }, i) => join(work, i + extname(out)))
    const result = await build(staged)
    for (const [i, target] of targets.entries()) {
      check()
      const { out, existing } = target
      if (!(await stat(staged[i])).isFile()) throw new Error('document builder produced no file')
      if (existing) {
        const current = await destination(out)
        if (!current || identity(current) !== identity(existing) || current.mtimeNs !== existing.mtimeNs) {
          throw new Error(`output changed during generation: ${out}`)
        }
        target.backup = join(work, `backup-${i}`)
        await copyFile(out, target.backup, constants.COPYFILE_EXCL)
        await rename(staged[i], out)
      } else {
        await copyFile(staged[i], out, constants.COPYFILE_EXCL)
      }
      installed.push(target)
    }
    return result
  } catch (error) {
    for (const { out, backup } of installed.reverse()) {
      try {
        if (backup) await rename(backup, out)
        else await unlink(out)
      } catch {
        retain = true
      }
    }
    if (retain) throw new Error(`document rollback incomplete, inspect ${work}: ${error.message}`, { cause: error })
    throw error
  } finally {
    if (!retain) await rm(work, { recursive: true, force: true, maxRetries: 3 })
  }
}

export function reportText(args) {
  const sensitive = args.include_sensitive_credentials === true
  const credentials = args.credentials ?? []
  const text = sensitive ? value => String(value ?? '') : createRedactor(credentials.map(row => String(row.value ?? '')))
  const lines = (values, name) => {
    if (values === undefined) return []
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string')) throw new Error(`${name} must be a string array`)
    return values.map(text)
  }
  return {
    title: text(args.title),
    subtitle: text(args.subtitle),
    credentials: credentials.map(row => ({ item: text(row.item), value: sensitive ? text(row.value) : '[REDACTED]' })),
    notes: lines(args.notes, 'notes'),
    sections: args.sections.map(section => {
      if (section.images !== undefined && !Array.isArray(section.images)) throw new Error('section images must be an array')
      return {
        heading: text(section.heading), anchor: section.anchor, width_cm: section.width_cm,
        paragraphs: lines(section.paragraphs, 'paragraphs'), commands: lines(section.commands, 'commands'),
        images: (section.images ?? []).map(image => {
          if (typeof image?.path !== 'string' || !image.path.trim()) throw new Error('image path must be a non-empty string')
          return { path: image.path, caption: text(image.caption), width_cm: image.width_cm }
        }),
      }
    }),
  }
}

export async function cleanUnusedProbes(images, notes, check) {
  const used = new Set(await Promise.all(images.map(fileId)))
  const removed = []
  for (const dir of new Set(images.map(path => dirname(path)))) {
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) }
    catch (error) { notes.push(`无法检查过程截图目录 ${dir} (${error.code})`); continue }
    for (const entry of entries) {
      if (!entry.isFile() || !/^_probe-.+\.(?:png|jpe?g)$/iu.test(entry.name)) continue
      check()
      const file = join(dir, entry.name)
      try {
        if (used.has(await fileId(file))) continue
        await unlink(file)
        removed.push(file)
      } catch (error) {
        notes.push(`无法清理过程截图 ${file} (${error.code})`)
      }
    }
  }
  return removed
}
