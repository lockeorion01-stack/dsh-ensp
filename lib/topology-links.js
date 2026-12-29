import { MODEL_SPECS } from '../upstream/lizi600jin/src/core/build.mjs'
import { topologyTags } from './topology-xml.js'

function declarations(xml) {
  const devices = [], lines = []
  let parent
  for (const { name, attrs, closing, empty } of topologyTags(xml, ['dev','interface','line','interfacePair'])) {
    if (name === 'dev' || name === 'line') {
      if (closing) {
        if (parent?.name !== name) throw Error('Mismatched topology declaration ' + name)
        parent = undefined
      } else {
        if (parent) throw Error('Nested device or line declarations are not supported')
        const row = { name, attrs, children: [] }
        if (name === 'dev') devices.push(row)
        else lines.push(row)
        if (!empty) parent = row
      }
    } else if (!closing && ((name === 'interface' && parent?.name === 'dev') ||
        (name === 'interfacePair' && parent?.name === 'line'))) {
      parent.children.push(attrs)
    }
  }
  if (parent) throw Error('Unclosed topology declaration ' + parent.name)
  return { devices, lines }
}

// Read the device's own declaration order. Never map an unknown or invalid
// port index to a guessed GE port; return it as unresolved evidence instead.
export function topologyLldpLinks(xml) {
  const declared = declarations(xml)
  const devices = new Map(), names = new Set()
  for (const { attrs: d, children } of declared.devices) {
    const ports = []
    const spec = Object.hasOwn(MODEL_SPECS, d.model) ? MODEL_SPECS[d.model] : undefined
    let groupIndex = 0, legacyMismatch = false
    if (!d.id?.trim() || !d.name?.trim() || devices.has(d.id) || names.has(d.name.toLowerCase())) throw new Error('topology requires unique device IDs and names')
    names.add(d.name.toLowerCase())
    for (const p of children) {
      if (p.interfaceIndex !== undefined) {
        const family = { GE: 'GigabitEthernet', Ethernet: 'Ethernet', XGE: 'TenGigabitEthernet', Serial: 'Serial' }[p.type]
        ports.push(typeof family === 'string' && [p.slotIndex, p.cardIndex, p.interfaceIndex].every(v => /^\d+$/u.test(v ?? ''))
          ? `${family}${p.slotIndex}/${p.cardIndex}/${p.interfaceIndex}` : null)
      } else {
        const count = Number(p.count)
        if (!Number.isInteger(count) || count < 1 || count > 256) throw new Error('invalid interface declaration count')
        const group = spec?.groups[groupIndex++]
        if (!group || group[0] !== p.sztype || group[1] !== p.interfacename || group[2] !== count) legacyMismatch = true
        const prefix = group?.[4] ?? (group?.[1] === 'GE' ? 'GigabitEthernet0/0/' : 'Ethernet0/0/')
        for (let i = 0; i < count; i++) ports.push(group && prefix ? `${prefix}${(group[3] ?? spec.base) + i}` : null)
      }
    }
    if (groupIndex && groupIndex !== spec?.groups.length) legacyMismatch = true
    devices.set(d.id, { ...d, ports: legacyMismatch ? ports.map(() => null) : ports })
  }
  const links = [], excluded = [], unresolved = []
  for (const { attrs: line, children: pairs } of declared.lines) {
    const a = devices.get(line.srcDeviceID), b = devices.get(line.destDeviceID)
    const descriptor = { a: a?.name ?? line.srcDeviceID, b: b?.name ?? line.destDeviceID }
    if (!pairs.length) unresolved.push({ ...descriptor, reason: 'Missing interfacePair declaration' })
    for (const pair of pairs) {
      const indices = [pair.srcIndex, pair.tarIndex ?? pair.destIndex]
      const conflict = pair.tarIndex !== undefined && pair.destIndex !== undefined && pair.tarIndex !== pair.destIndex
      if (!a || !b || conflict || !indices.every(v => /^\d+$/u.test(v ?? '')) || !a.ports[Number(indices[0])] || !b.ports[Number(indices[1])]) {
        unresolved.push({ ...descriptor, reason: 'Unknown device or unmapped declared interface index' }); continue
      }
      const link = { a: a.name, a_port: a.ports[Number(indices[0])], b: b.name, b_port: b.ports[Number(indices[1])] }
      if ([a.model, b.model].some(model => ['PC', 'Client', 'Server', 'Cloud'].includes(model))) excluded.push({ ...link, reason: 'Endpoint does not participate in LLDP verification' })
      else links.push(link)
    }
  }
  return { links, excluded, unresolved }
}
