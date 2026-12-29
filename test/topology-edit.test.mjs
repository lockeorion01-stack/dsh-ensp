import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, readdir, rm, link } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as topo from '../lib/topo.js'
import { createRegistry } from '../mcp/server.js'
import { topologyLldpLinks } from '../lib/topology-links.js'

test('LLDP uses the same identities as inventory and ignores inert devices and lines', () => {
  const iface = '<interface type="GE" slotIndex="0" cardIndex="0" interfaceIndex="1"/>'
  const pair = '<line srcDeviceID="1" destDeviceID="2"><interfacePair srcIndex="0" tarIndex="0"/></line>'
  const xml = `<topo><dev id="zero" name="unconnected"/><dev id='1' name='A&#49;' model='AR2220'>${iface}</dev>
    <dev id="2" name="B" model="AR2220">${iface}</dev>${pair}<![CDATA[${pair}]]></topo>`
  const result = topologyLldpLinks(xml)
  assert.deepEqual(result.unresolved, [])
  assert.deepEqual(result.links, [{a:'A1', a_port:'GigabitEthernet0/0/1', b:'B', b_port:'GigabitEthernet0/0/1'}])
  assert.throws(() => topologyLldpLinks(xml.replace('name="B"', 'name="a1"')), /unique/)
  assert.equal(topologyLldpLinks(xml.replace('tarIndex="0"', 'tarIndex="0" destIndex="1"')).unresolved.length, 1)
})

test('PC key-value format stays in its original format', () => {
  const xml = pc('ip=192.168.1.10&amp;mask=255.255.255.0')
  const next = topo.setDeviceIpv4(xml, 'PC1', { ip:'192.168.1.20', gateway:'192.168.1.1' })
  assert.equal(topo.parseTopo(next).devices[0].settings, 'ip=192.168.1.20&mask=255.255.255.0&gateway=192.168.1.1')
})

const devices = '<dev id="1" name="R1" model="AR2220" com_port="9001"/><dev id="2" name="R2" model="AR2220" com_port="9002"/>'
const original = '<topo><devices>' + devices + '</devices></topo>'
const pc = settings => `<topo><dev id="3" name="PC1" model="PC" settings="${settings}"/></topo>`

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'ensp-editor-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'lab.topo')
  await writeFile(file, original)
  const { tools, exec } = createRegistry({ workspace: root, overrides: { diagnosticLogging: false } })
  const edit = args => tools.find(tool => tool.name === 'ensp_topo').handler({
    topology_path: 'lab.topo', action: 'rename', renames: [{ from: 'R1', to: 'Edge' }], ...args,
  }, exec)
  return { root, file, edit }
}

test('overwriting topology never edits the input, even through a hard link', async t => {
  const { root, file, edit } = await setup(t)
  const alias = join(root, 'alias.topo')
  await link(file, alias)
  for (const out_path of ['lab.topo','alias.topo','unrelated.txt']) {
    await assert.rejects(edit({ out_path, allow_overwrite: true }), /source|input|\.topo/i)
    assert.equal(await readFile(file, 'utf8'), original)
  }
  assert.deepEqual((await readdir(root)).sort(), ['alias.topo','lab.topo'])
  await writeFile(join(root,'copy.topo'), 'old')
  assert.equal((await edit({ out_path:'copy.topo', allow_overwrite:true })).ok, true)
  assert.equal(await readFile(join(root, 'copy.topo'), 'utf8'), original.replace('R1', 'Edge'))
})

test('batch renames bind to the original devices and preserve XML replacement characters literally', async t => {
  const { edit, file } = await setup(t)
  const swapped = await edit({ renames: [{ from: 'R1', to: 'R2' }, { from: 'R2', to: 'R1' }] })
  assert.deepEqual(swapped.devices.map(row => [row.name, row.comPort]), [['R2',9001],['R1',9002]])
  assert.equal(await readFile(file, 'utf8'), original)
  const name = '$&-$1-$2-<A>"中国"'
  assert.equal(topo.parseTopo(topo.renameDevice(original, 'R1', name)).devices[0].name, name)
})

test('conflicting rename identities fail before creating output', async t => {
  const { edit, root } = await setup(t)
  for (const renames of [
    [{ from: 'R1', to: 'r2' }], [{ from: 'R1', to: '' }], [{ from: 'R1' }],
    [{ from: 'R1', to: 'a' }, { from: 'R1', to: 'b' }],
    [{ from: 'R1', to: 'a' }, { from: 'R2', to: 'A' }],
    [{ from: 'R1', to: 'A\nB' }],
  ]) await assert.rejects(edit({ renames }), /name|rename|required/iu)
  assert.deepEqual(await readdir(root), ['lab.topo'])
})

test('inventory and editing skip disabled XML, preserve extension attributes and validate exact port strings', () => {
  const inert = '<!--' + devices + '--><![CDATA[<txttip content="old"/>' + devices + ']]>'
  const doc = `<topo>${inert}<dev id='1' ext-name="opaque" name = "R&#49;" com_port="9001oops" model="AR2220"/></topo>`
  const parsed = topo.parseTopo(doc)
  assert.equal(parsed.devices.length, 1)
  assert.equal(parsed.devices[0].name, 'R1')
  assert.equal(parsed.devices[0].comPort, 0)
  assert.equal(parsed.annotationCount, 0)
  const fixed = doc.replace('9001oops', '0')
  const renamed = topo.renameDevice(fixed, 'R1', 'R3')
  assert.equal(renamed, fixed.replace('R&#49;', 'R3'))
  assert.equal(topo.renumberComPorts(renamed).assigned[0].comPort, 2000)
  assert.throws(() => topo.parseTopo(original.replace('name="R1"', 'name="R1" name="R3"')), /duplicate/)
  assert.throws(() => topo.setComPort(original.replace('name="R2"', 'name="R1"'), 'R1', 9300), /duplicate|ambiguous/)
})

test('IP edits require validated static endpoints and leave unrelated settings intact', () => {
  for (const update of [{}, { ip: '10.0.0.256' }, { gateway: '10.0.0.1 -simpc_dhcp_state 1' }, { mask: '255.0.255.0' }]) {
    assert.throws(() => topo.setDeviceIpv4(pc(''), 'PC1', update), /IPv4|mask|ip/i)
  }
  assert.throws(() => topo.setDeviceIpv4(original, 'R1', { ip:'10.0.0.1' }), /endpoint|PC/i)
  assert.throws(() => topo.setDeviceIpv4(pc('-simpc_dhcp_state 1'), 'PC1', { ip:'10.0.0.1' }), /DHCP/i)
  assert.throws(() => topo.setDeviceIpv4(pc('-simpc_ip 0.0.0.0 -simpc_ip 1.1.1.1'), 'PC1', { ip:'10.0.0.1' }), /duplicate/)
  const settings = '-simpc_ip 10.0.0.1 -simpc_mask 255.255.255.0 -simpc_dhcp_state 0'
  assert.equal(topo.setDeviceIpv4(pc(settings), 'PC1', {ip:'10.0.0.2'}), pc(settings.replace('10.0.0.1','10.0.0.2')))
})

test('suggested names cannot collide with endpoints or case variants', () => {
  const list = [{ name: 'sw1', model: 'PC' }, { name: 'bridge', model: 'S5700' }]
  assert.equal(topo.suggestNames(list)[1].name,'SW2')
})
