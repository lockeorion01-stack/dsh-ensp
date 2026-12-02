import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import { isSafeProbeCommand } from '../lib/command-effects.js'
import { lookupVrpCommands, prepareReferenceRequest } from '../lib/vrp-command-lookup.js'

const lookup = args => lookupVrpCommands(prepareReferenceRequest({ ...args, action: 'commands' }))

test('offline VRP lookup handles Chinese topics and command prefixes without substituting other topics', () => {
  const single = lookup({ query: '如何配置ＯＳＰＦ单区域', model: 'ar2220', firmware: 'v200r003c00' })
  assert.equal(single.ok, true)
  assert.equal(single.status, 'matched')
  assert.equal(single.firmware_status, 'recognized')
  assert.deepEqual(single.matches.map(item => item.id), ['ospf-single'])
  assert.equal(single.matches[0].evidence, 'reference')
  assert.equal(single.matches[0].view, 'system')
  assert.ok(single.matches[0].commands.includes('area 0'))
  assert.deepEqual(single.matches[0].verify, ['display ospf peer brief', 'display ip routing-table protocol ospf'])

  const trunk = lookup({ query: 'port trunk allow-pass vlan 10 20', model: 'S5700' })
  assert.deepEqual(trunk.matches.map(item => item.id), ['vlan-trunk'])
  assert.deepEqual(lookup({ query: 'VLAN', model: 'S3700' }).matches.map(item => item.id),
    ['vlan-access', 'vlan-trunk', 'vlanif'])
  for (const [query, model, status] of [
    ['port trunk allow-pass vlan 10', 'AR2220', 'model_mismatch'],
    ['vlanif', 'AC6005', 'model_mismatch'],
    ['OSPF 认证', 'AR2220', 'not_found'],
    ['NETCONF YANG', 'AR2220', 'not_found'],
  ]) {
    const result = lookup({ query, model })
    assert.equal(result.ok, true)
    assert.equal(result.status, status)
    assert.deepEqual(result.matches, [])
  }
})

test('VRP evidence and version-specific syntax respect exact software versions', () => {
  const query = 'display lldp neighbor brief'
  const historical = lookup({ query, model: 'USG6000V1', firmware: 'V500R005C10SPC300' })
  assert.equal(historical.model, 'USG6000V')
  assert.deepEqual(historical.matches.map(item => item.id), ['usg-lldp-neighbors'])
  assert.equal(historical.matches[0].evidence, 'historical')
  assert.deepEqual(historical.matches[0].commands, [])
  assert.ok(historical.matches[0].verify.includes('display lldp neighbor'))
  const unknown = lookup({ query, model: 'USG6000V', firmware: '5.170' })
  assert.equal(unknown.firmware_status, 'unverified')
  assert.equal(unknown.matches[0].evidence, 'reference')

  const nat = { query: 'Easy-IP', model: 'USG6000V' }
  const pending = lookup(nat)
  assert.equal(pending.firmware_status, 'version_required')
  assert.equal(pending.matches[0].firmware, 'V500R005C10SPC300')
  const mismatch = lookup({ ...nat, firmware: 'V500R005C10SPC301' })
  assert.equal(mismatch.status, 'firmware_mismatch')
  assert.deepEqual(mismatch.matches, [])
  const exact = lookup({ ...nat, firmware: 'V500R005C10SPC300' })
  assert.ok(exact.matches[0].commands.includes('action source-nat easy-ip'))
  assert.throws(() => lookup({ query, firmware: 'V200R003C00' }), /firmware requires model/u)
  assert.throws(() => lookup({ query: ' ' }), /non-empty query/u)
})

test('every bundled topic is searchable and has provenance and read-only verification commands', async () => {
  const root = new URL('../', import.meta.url)
  const catalog = JSON.parse(await readFile(new URL('lib/vrp-command-catalog.json', root), 'utf8'))
  assert.equal(new Set(catalog.entries.map(item => item.id)).size, catalog.entries.length)
  for (const [id, source] of Object.entries(catalog.sources)) {
    assert.ok(source.title, id)
    if (source.path) await access(new URL(source.path, root))
    else assert.equal(new URL(source.url).protocol, 'https:', id)
  }
  for (const entry of catalog.entries) {
    const result = lookup({ query: entry.id, model: entry.models[0], firmware: entry.firmware })
    const match = result.matches.find(item => item.id === entry.id)
    assert.ok(match, entry.id)
    assert.ok(match.sources.length && match.sources.every(Boolean), entry.id)
    assert.ok(match.verify.length && match.verify.every(command => isSafeProbeCommand(command)), entry.id)
  }
})
