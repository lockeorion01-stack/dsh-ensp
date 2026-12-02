import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { checkControl, remainingTime } from './execution-control.js'

/**
 * Run a short-lived program and collect its output.
 *
 * Output goes through temporary files rather than stdio pipes: piped stdio is
 * unavailable inside some harness sandboxes (``spawn EPERM``), while plain file
 * descriptors always work and keep the child console-free.
 */
export async function runProcess(command, args, {
  timeoutMs = 15000, env = process.env, signal, input, binary = false, maxOutputBytes = Infinity,
} = {}) {
  signal?.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ensp-proc-'))
  const inputPath = join(dir, 'in'), outPath = join(dir, 'out'), errPath = join(dir, 'err')
  const handles = []
  const fd = async (file, flags) => {
    const handle = await open(file, flags, 0o600)
    handles.push(handle)
    return handle.fd
  }
  try {
    if (input !== undefined) await writeFile(inputPath, input, { flag: 'wx', mode: 0o600 })
    const stdio = [input === undefined ? 'ignore' : await fd(inputPath, 'r'), await fd(outPath, 'wx'), await fd(errPath, 'wx')]
    signal?.throwIfAborted()
    let child
    try { child = spawn(command, args, { stdio, windowsHide: true, env }) }
    catch (error) { return { code: -1, stdout: binary ? Buffer.alloc(0) : '', stderr: error.message, spawnFailed: true } }
    const outcome = await new Promise(resolve => {
      let interrupted = false, spawnError
      const stop = () => {
        interrupted = true
        try { child.kill() } catch { /* The process may already have exited. */ }
      }
      const timer = setTimeout(stop, timeoutMs)
      signal?.addEventListener('abort', stop, { once: true })
      child.on('error', error => { spawnError = error })
      // The child owns inherited descriptors until it exits.
      child.once('close', code => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
        resolve({ code: interrupted ? -1 : code ?? -1, interrupted, spawnError })
      })
      if (signal?.aborted) stop()
    })
    if ((await stat(outPath)).size > maxOutputBytes || (await stat(errPath)).size > maxOutputBytes) {
      throw new Error('helper process output exceeds its byte limit')
    }
    const [stdout, stderr] = await Promise.all([readFile(outPath, binary ? null : 'utf8'), readFile(errPath, 'utf8')])
    return { code: outcome.code, stdout, stderr: stderr + (outcome.spawnError?.message ?? ''),
      interrupted: outcome.interrupted, spawnFailed: child.pid === undefined }
  } finally {
    await Promise.allSettled(handles.map(handle => handle.close()))
    await rm(dir, { recursive: true, force: true })
  }
}

const PROBE_SCRIPT = [
  'import sys',
  'mods = {}',
  'for name in ("win32gui", "win32ui", "win32api", "win32process", "win32clipboard", "PIL"):',
  '    try:',
  '        __import__(name)',
  '        mods[name] = True',
  '    except Exception as exc:',
  '        mods[name] = str(exc)',
  'print(sys.executable)',
  'print(sys.version.split()[0])',
  'for key in sorted(mods):',
  '    print(key, mods[key])',
].join('\n')

/**
 * Guess where a pywin32-capable Python lives: the per-user installs first, then
 * machine-wide ones, newest version first so the probe stops early.
 */
export function discoverPythonCandidates() {
  const homes = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Python') : '',
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Python') : '',
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Python') : '',
    'C:/Python313', 'C:/Python312', 'C:/Python311',
  ].filter(Boolean)
  const found = []
  for (const home of homes) {
    const direct = join(home, 'python.exe')
    if (existsSync(direct)) found.push(direct)
    let entries = []
    try {
      entries = readdirSync(home, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const exe = join(home, entry.name, 'python.exe')
      if (existsSync(exe)) found.push(exe)
    }
  }
  const unique = [...new Set(found.map((path) => path.replace(/\\/gu, '/')))]
  return unique.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
}

export function pythonCandidates(config = {}) {
  // Windows Store aliases are launchers, not usable Python runtimes.
  const fromPath = process.platform === 'win32'
    ? (process.env.PATH ?? '').split(delimiter).map(dir => dir.replace(/^"|"$/gu, ''))
      .filter(dir => dir && !/[\\/]WindowsApps[\\/]?$/iu.test(dir))
      .map(dir => join(dir, 'python.exe')).filter(existsSync)
    : ['python3', 'python']
  return [...new Set([config.pythonExecutable, ...(config.pythonCandidates ?? []), process.env.ENSP_PYTHON,
    ...discoverPythonCandidates(), ...fromPath].filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))]
}

/**
 * Find a Python interpreter that has pywin32 + Pillow, and its pythonw sibling.
 * pythonw matters: it never flashes a console window during a batch.
 */
export async function resolveRuntime(config, cache, options = {}) {
  if (cache?.runtime) return cache.runtime
  const failures = []
  for (const exe of pythonCandidates(config)) {
    checkControl(options)
    const result = await runProcess(exe, ['-c', PROBE_SCRIPT], { timeoutMs: remainingTime(options, 20000), signal: options.control?.signal ?? options.signal })
    checkControl(options)
    if (result.code !== 0) {
      failures.push(`${exe}: probe failed ${result.stderr.trim().slice(0, 160)}`)
      continue
    }
    const lines = result.stdout.trim().split(/\r?\n/u)
    const realExe = lines[0]?.trim() ?? exe
    const version = lines[1]?.trim() ?? ''
    const modules = {}
    for (const line of lines.slice(2)) {
      const [key, ...rest] = line.split(' ')
      modules[key] = rest.join(' ') === 'True'
    }
    const missing = ['win32gui', 'win32ui', 'win32api', 'win32process', 'win32clipboard', 'PIL'].filter(key => modules[key] !== true)
    if (missing.length > 0) {
      failures.push(`${exe}: missing ${missing.join(', ')}`)
      continue
    }
    const pythonw = realExe.replace(/python\.exe$/iu, 'pythonw.exe')
    const runtime = {
      python: realExe,
      pythonw: existsSync(pythonw) ? pythonw : realExe,
      version,
      modules,
    }
    if (cache) cache.runtime = runtime
    return runtime
  }
  const hint = 'Set pythonExecutable to a python.exe that can `import win32gui, win32ui, PIL`.'
  const tried = failures.length > 0 ? failures.join(' | ') : 'no candidate found'
  throw new Error(`dsh-ensp: no usable Python runtime for the GUI bridge (${tried}). ${hint}`)
}
