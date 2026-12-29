/**
 * .topo reader/writer.
 *
 * An eNSP topology is XML, including legacy GB18030 and Unicode files.
 * Every device carries the facts the automation needs - name, model, console
 * ``com_port`` (the telnet port once started), canvas ``cx``/``cy`` and the
 * label anchor ``edit_left``/``edit_top``.  Edits are textual attribute
 * replacements so unknown elements survive untouched.
 */

import { readFile, writeFile, open, rename, unlink, lstat, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { topologyTags, editDeviceTags, setAttribute } from './topology-xml.js'
import { isIP } from 'node:net'
import { pythonCandidates, runProcess } from './python-runtime.js'
import { checkControl, remainingTime } from './execution-control.js'

function numeric(value, fallback = 0) {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** Parse the parts of a topology that automation cares about. */
export function parseTopo(text) {
  const devices = [], annotations = []
  let version = ''
  for (const { name, attrs, closing } of topologyTags(text, ['topo', 'dev', 'txttip'])) {
    if (closing) continue
    if (name === 'topo') { version = attrs.version ?? ''; continue }
    if (name === 'txttip') { if (attrs.content !== undefined) annotations.push(attrs.content); continue }
    if (!attrs.id) continue
    const port = /^\d+$/u.test(attrs.com_port) ? Number(attrs.com_port) : 0
    devices.push({
      id: attrs.id,
      name: attrs.name ?? '',
      model: attrs.model ?? '',
      comPort: port <= 65535 ? port : 0,
      cx: numeric(attrs.cx),
      cy: numeric(attrs.cy),
      editLeft: numeric(attrs.edit_left),
      editTop: numeric(attrs.edit_top),
      mac: attrs.system_mac ?? '',
      settings: attrs.settings ?? '',
    })
  }
  return { version, devices, annotationCount: annotations.length, annotations }
}

export async function readTopo(path) {
  const bytes = await readFile(path)
  let raw, encoding = 'utf-8'
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le'
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be'
  try { raw = new TextDecoder(encoding, { fatal: true }).decode(bytes) }
  catch {
    encoding = 'gb18030'
    raw = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  }
  return { text: raw, encoding, bom: encoding === 'utf-8' && bytes.subarray(0, 3).equals(Buffer.from([0xef,0xbb,0xbf])), ...parseTopo(raw) }
}

/** eNSP 1.2.0.500 crashes opening five-digit console ports. TCP CLI ports
 * remain independent of this native topology compatibility constraint. */
export function validateTopoConsolePorts(text) {
  const used = new Set()
  for (const { attrs, closing } of topologyTags(text, ['dev'])) {
    if (closing) continue
    const raw = attrs.com_port ?? '0'
    const port = Number(raw)
    if (port && (!attrs.id?.trim() || !attrs.name?.trim())) throw new Error('Console device has a missing id or name; refusing incomplete topology verification')
    if (!/^\d+$/u.test(raw) || !Number.isInteger(port) || port > 9999) {
      throw new Error(`invalid com_port for ${attrs.name ?? attrs.id}: ${raw}; eNSP topology requires 0..9999`)
    }
    if (port && used.has(port)) throw new Error(`duplicate com_port: ${port}`)
    if (port) used.add(port)
  }
}

/** Validate explicit native endpoint arguments before handing them to eNSP.
 * Empty settings use native defaults. Never infer repairs for legacy files. */
export function validateNativeEndpointSettings(text) {
  const known=new Set(['-domain','-eth','-ipaddr','-ipmask','-gateway','-ipv6addr','-ipv6gateway','-prefixlen','-ipv4dns','-ipv6dns','-dnslist'])
  for(const device of parseTopo(text).devices){
    if(!/^(Server|Client)$/iu.test(device.model)||!device.settings.trim())continue
    const parts=device.settings.trim().split(/\s+/u),seen=new Set()
    for(let i=0;i<parts.length;i++){
      const key=parts[i]
      if(!known.has(key))continue
      if(seen.has(key))throw Error(`Native endpoint ${device.name}: duplicate ${key}`)
      seen.add(key)
      const value=parts[i+1]
      if(!value||value.startsWith('-'))throw Error(`Native endpoint ${device.name}: missing value for ${key}`)
      if(['-ipaddr','-ipmask','-gateway','-ipv4dns'].includes(key)&&isIP(value)!==4)throw Error(`Native endpoint ${device.name}: invalid IPv4 for ${key}`)
      if(['-ipv6addr','-ipv6gateway','-ipv6dns'].includes(key)&&isIP(value)!==6)throw Error(`Native endpoint ${device.name}: invalid IPv6 for ${key}`)
      if(key==='-eth'&&!/^(?:[a-f\d]{2}[:-]){5}[a-f\d]{2}$/iu.test(value))throw Error(`Native endpoint ${device.name}: invalid MAC for ${key}`)
      if(key==='-prefixlen'&&(!/^\d+$/u.test(value)||Number(value)>128))throw Error(`Native endpoint ${device.name}: invalid IPv6 prefix`)
      i++
    }
  }
}

/** Replace one attribute on the ``<dev>`` tag whose ``name`` matches. */
function patchDevTag(text, name, patcher) {
  let hit = false
  const next = editDeviceTags(text, (tag, attrs) => {
    if (!attrs.id || attrs.name !== name) return tag.raw
    if (hit) throw new Error('ambiguous duplicate device name')
    hit = true
    return patcher(tag, attrs)
  })
  return { text: next, hit }
}

/** Rename a device (the topology-side name shown on the canvas). */
export function renameDevice(text, from, to) {
  return renameDevices(text, [{ from, to }])
}

export function renameDevices(text, renames) {
  const replacements = new Map(), matched = new Set(), finalNames = new Set()
  for (const item of renames) {
    const { from, to } = item ?? {}
    if (typeof from !== 'string' || !from.trim() || typeof to !== 'string' || !to.trim()
        || to !== to.trim() || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(to)) throw Error('Invalid rename source or target name')
    if (replacements.has(from)) throw Error('Duplicate rename source name')
    replacements.set(from, to)
  }
  const next = editDeviceTags(text, (tag, attrs) => {
    if (!attrs.id || !attrs.name) return tag.raw
    const name = replacements.get(attrs.name) ?? attrs.name
    const key = name.toLowerCase()
    if (finalNames.has(key)) throw Error('Duplicate or ambiguous device name after rename')
    finalNames.add(key)
    if (!replacements.has(attrs.name)) return tag.raw
    matched.add(attrs.name)
    return setAttribute(tag, 'name', name)
  })
  if (matched.size !== replacements.size) throw Error('Rename source name not found in topology')
  return next
}

/** Assign a console/telnet port to a device. */
export function setComPort(text, name, port) {
  const { text: next, hit } = patchDevTag(text, name, (tag) => setAttribute(tag, 'com_port', port))
  if (!hit) throw new Error(`device "${name}" not found in topology`)
  validateTopoConsolePorts(next)
  return next
}

/** Give every startable device a stable, unique console port. */
export function renumberComPorts(text, { start = 2000 } = {}) {
  validateTopoConsolePorts(text)
  if (!Number.isInteger(start) || start < 1 || start > 9999) throw new Error('start must be 1..9999')
  const used = new Set(parseTopo(text).devices.map((device) => device.comPort).filter(Boolean))
  let port = start
  const assigned = []
  const next = editDeviceTags(text, (tag, attrs) => {
    const model = attrs.model ?? ''
    if (!/^(AR|S\d|USG|NE|Router|WLAN)/iu.test(model)) return tag.raw
    const current = Number.parseInt(attrs.com_port ?? '0', 10) || 0
    if (current > 0) {
      assigned.push({ name: attrs.name ?? '', comPort: current })
      return tag.raw
    }
    while (used.has(port)) port++
    if (port > 9999) throw new Error('no available topology console ports at or above start')
    const chosen = port++
    used.add(chosen)
    assigned.push({ name: attrs.name ?? '', comPort: chosen })
    return setAttribute(tag, 'com_port', chosen)
  })
  return { text: next, assigned }
}

function setSetting(settings, key, value) {
  const occurrences = settings.split(/\s+/u).filter(part => part === key).length
  if (occurrences > 1) throw Error('duplicate IPv4 setting ' + key)
  const pattern = new RegExp(`(^|\\s)${key}\\s+(?!-)\\S+`, 'u')
  if (occurrences && !pattern.test(settings)) throw Error('missing IPv4 value for ' + key)
  if (occurrences) return settings.replace(pattern, `$1${key} ${value}`)
  return `${settings}${settings.endsWith(' ') || settings === '' ? '' : ' '}${key} ${value}`
}

/** Set IPv4 of a PC (``-simpc_*``) or a Server/Client (``-ipaddr``...) device. */
export function setDeviceIpv4(text, name, { ip, mask, gateway }) {
  validateNativeEndpointSettings(text)
  if ([ip, mask, gateway].every(value => value === undefined)) throw Error('At least one IPv4 setting is required')
  for (const [field, value] of Object.entries({ ip, mask, gateway })) {
    if (value !== undefined && (typeof value !== 'string' || isIP(value) !== 4)) throw Error('Invalid IPv4 ' + field)
  }
  if (mask && !/^1*0*$/u.test(mask.split('.').map(octet => Number(octet).toString(2).padStart(8, '0')).join(''))) {
    throw Error('IPv4 mask must contain contiguous leading ones')
  }
  const { text: next, hit } = patchDevTag(text, name, (tag, attrs) => {
    let settings = attrs.settings ?? ''
    const isPc = /^(?:PC|SimPC)$/iu.test(attrs.model) || /(?:^|\s)-simpc_/iu.test(settings)
    if (!isPc && !/^(?:Server|Client)$/iu.test(attrs.model)) throw Error('set-ip requires a PC, Client or Server endpoint')
    if (/(?:^|\s)-simpc_dhcp_state\s+1(?:\s|$)/u.test(settings)) throw Error('Cannot apply static IPv4 settings to a DHCP endpoint')
    if (isPc && /^(?:ip|mask|gateway)=/u.test(settings)) {
      const entries = settings.split('&')
      for (const [field, value] of Object.entries({ ip, mask, gateway })) {
        if (value === undefined) continue
        const indexes = entries.flatMap((item, i) => item.startsWith(field + '=') ? [i] : [])
        if (indexes.length > 1) throw Error('duplicate IPv4 setting ' + field)
        entries[indexes[0] ?? entries.length] = field + '=' + value
      }
      return setAttribute(tag, 'settings', entries.join('&'))
    }
    if (ip !== undefined) settings = setSetting(settings, isPc ? '-simpc_ip' : '-ipaddr', ip)
    if (mask !== undefined) settings = setSetting(settings, isPc ? '-simpc_mask' : '-ipmask', mask)
    if (gateway !== undefined) settings = setSetting(settings, isPc ? '-simpc_gateway' : '-gateway', gateway)
    return setAttribute(tag, 'settings', settings)
  })
  if (!hit) throw new Error(`device "${name}" not found in topology`)
  return next
}

export async function writeTopo(path, text, { encoding = 'utf-8', flag = 'w', bom = false, pythonConfig, sourcePath, ...options } = {}) {
  checkControl(options)
  validateTopoConsolePorts(text)
  validateNativeEndpointSettings(text)
  let bytes
  if (encoding === 'utf-8') bytes = Buffer.from((bom ? '\uFEFF' : '') + text, 'utf8')
  else if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    if (encoding === 'utf-16be') bytes.swap16()
  } else if (encoding === 'gb18030') {
    // GB18030 uses the standard library, so pywin32 is optional here.
    const script = 'import sys; sys.stdout.buffer.write(sys.stdin.buffer.read().decode("utf-8").encode("gb18030", errors="strict"))'
    const input = Buffer.from(text, 'utf8'), failures = []
    for (const python of pythonCandidates(pythonConfig)) {
      try {
        const result = await runProcess(python, ['-c', script], {
          input, binary: true, maxOutputBytes: 64 * 1024 * 1024,
          timeoutMs: remainingTime(options, 15000), signal: options.control?.signal ?? options.signal,
        })
        checkControl(options)
        if (result.code === 0 && result.stdout.length) {
          bytes = result.stdout
          break
        }
        failures.push(`${python}: ${result.interrupted ? 'timed out' : result.stderr.trim().slice(0, 160) || 'no encoded output'}`)
      } catch (error) {
        checkControl(options)
        failures.push(`${python}: ${error.message}`)
      }
    }
    if (!bytes) throw new Error(`Unable to encode topology as GB18030. Configure pythonExecutable/--python or ENSP_PYTHON. ${failures.join(' | ') || 'No Python runtime was found.'}`)
  } else throw new Error(`Unsupported topology encoding: ${encoding}`)
  if (new TextDecoder(encoding, { fatal: true }).decode(bytes) !== text.replace(/^\uFEFF/u, '')) {
    throw new Error(`Topology cannot be represented losslessly as ${encoding}`)
  }
  checkControl(options)
  if (flag === 'wx') return writeFile(path, bytes, { flag })
  if (flag !== 'w') throw Error('Unsupported topology output mode')
  let existing
  try { existing = await lstat(path, { bigint: true }) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (existing && !existing.isFile()) throw Error('Topology output must be a regular file, not a link')
  if (sourcePath && existing) {
    const source = await stat(sourcePath, { bigint: true })
    if (source.dev === existing.dev && source.ino === existing.ino) throw Error('Topology output must differ from the source file')
  }
  // Keep the old copy intact until the replacement has been fully written.
  const temporary = join(dirname(path), '.topo-' + randomUUID() + '.tmp')
  const file = await open(temporary, 'wx', existing ? Number(existing.mode & 0o777n) : 0o600)
  try {
    try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
    checkControl(options)
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

/** Devices worth showing a human: name, model, telnet port. */
export function describeDevices(parsed) {
  return parsed.devices.map((device) => ({
    name: device.name,
    model: device.model,
    comPort: device.comPort,
    telnet: device.comPort > 0 ? `127.0.0.1:${device.comPort}` : null,
  }))
}

const CLIENT_MODELS = /^(PC|Client|Server|MCS|STA)/iu
const SWITCH_MODELS = /^(S\d|LSW)/iu
const ROUTER_MODELS = /^(AR|Router|NE)/iu
const FIREWALL_MODELS = /^(USG|FW|Eudemon)/iu

/**
 * Suggest SW1/SW2..., AR1/AR2..., FW1... names by role.
 *
 * Devices that already follow the convention keep their name, so renumbering
 * never swaps two existing devices. Numbering follows the topology's device
 * order, which is the order the devices were placed.
 */
export function suggestNames(devices) {
  const roleOf = (model) => {
    if (CLIENT_MODELS.test(model)) return null
    if (FIREWALL_MODELS.test(model)) return 'FW'
    if (SWITCH_MODELS.test(model)) return 'SW'
    if (ROUTER_MODELS.test(model)) return 'AR'
    return null
  }
  const taken = new Set(devices.map(device => device.name.toUpperCase()))
  const counters = { SW: 0, AR: 0, FW: 0 }
  const nextFree = (role) => {
    let number = 1
    for (;;) {
      const candidate = `${role}${number}`
      if (!taken.has(candidate)) {
        taken.add(candidate)
        return candidate
      }
      number += 1
    }
  }
  return devices.map((device) => {
    const model = device.model ?? ''
    const role = roleOf(model)
    if (!role) return { name: device.name, keep: true, reason: '终端设备保持原名' }
    if (new RegExp(`^${role}\\d+$`, 'u').test(device.name)) {
      counters[role] += 1
      return { name: device.name, keep: true, reason: '已符合命名规则' }
    }
    return { name: nextFree(role), from: device.name, keep: false }
  })
}
