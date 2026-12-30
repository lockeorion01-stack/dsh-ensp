// Use the desktop or CLI host's own compatibility gate and services in a
// separate process. Only a disposable test profile is loaded.
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, mkdir, rm, access, realpath } from 'node:fs/promises'
import { temporaryTree } from './temporary-tree.mjs'
import { checkPtcExport, verifyPtc } from './check-dsh-ptc.mjs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { dshHosts, supportedDshVersions, unsupportedDshVersions } from './dsh-versions.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
function option(name) {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  if (!args[i + 1] || args[i + 1].startsWith('--')) throw Error(`${name} needs a value`)
  return args[i + 1]
}

async function verify(hostModules) {
  // DSH records real paths for linked roots. createRequire retains the path it
  // is given, including junctions and 8.3 aliases used by Windows CI runners.
  const pluginRoot = await realpath(option('--plugin-root') ?? root)
  const modules = await realpath(hostModules)
  const host = name => import(pathToFileURL(join(modules, '@deepseek-ai', name, 'lib/index.js')).href)
  const [{ Context }, boot, { ToolsService }, { default: SystemPrompt }, { SkillRegistry }, { NativeToolRegistry }, { SessionDataService }, { default: SessionProjectionRegistry }] = await Promise.all([
    host('cordis'), host('dsh-app-boot'), host('dsh-tools'), host('dsh-system-prompt'), host('dsh-skill'), host('dsh-tool-registry-native'),
    host('dsh-session-data'), host('dsh-session-projection'),
  ])
  const manifest = JSON.parse(await readFile(join(pluginRoot, 'package.json'), 'utf8'))
  const runtime = boot.getDshRuntimeVersion()
  assert.equal(manifest.name, 'dsh-ensp-fusion')
  assert.equal(boot.evaluatePluginCompatibility(manifest, {}, runtime), undefined, 'manifest must pass without a version exemption')
  assert.ok(supportedDshVersions.includes(runtime), `unverified host: ${runtime}`)
  const compatibility = [...supportedDshVersions, ...unsupportedDshVersions].map(version => {
    const compatible = boot.evaluatePluginCompatibility(manifest, {}, version) === undefined
    assert.equal(compatible, supportedDshVersions.includes(version), `compatibility boundary: ${version}`)
    return { runtime: version, compatible }
  })
  const priorVersions = ['0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3','0.3.0-rc.4','0.3.0-rc.5','0.4.0-alpha.1']
  for (const [release, versions] of [
    ['1.1.7', ['0.3.0-rc.1']],
    ['1.1.8', priorVersions],
    ['1.1.9', [...priorVersions, '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1']],
  ]) {
    const prior = { ...manifest, version: release, peerDependencies: { ...manifest.peerDependencies, '@deepseek-ai/dsh-tools': versions.join(' || ') } }
    for (const version of supportedDshVersions) {
      assert.equal(boot.evaluatePluginCompatibility(prior, {}, version) === undefined, versions.includes(version), `${release} on ${version}`)
    }
  }
  const old = { ...manifest, version: '1.1.0', peerDependencies: { ...manifest.peerDependencies, '@deepseek-ai/dsh-tools': '0.0.1-rc.1' } }
  assert.deepEqual(boot.evaluatePluginCompatibility(old, {}, runtime)?.requirements, { '@deepseek-ai/dsh-tools': '0.0.1-rc.1' })
  const scratch = await temporaryTree('ensp-actual-host-')
  const cwd = scratch.root
  const ctx = new Context(), fibers = []
  try {
    const installAnchor = join(modules, '..', 'package.json')
    // The CLI matrix supplies a fresh pnpm installation. Other checks link the
    // source tree or unpacked tarball so the host can apply its SDK resolution.
    const installedHome = option('--test-profile-home')
    const home = installedHome ? await realpath(installedHome) : join(cwd, 'dsh-home')
    const dir = join(home, 'profiles', 'verify')
    if (!installedHome) {
      await mkdir(join(dir, 'node_modules'), { recursive: true })
      await scratch.link(pluginRoot, join(dir, 'node_modules', manifest.name))
      await writeFile(join(dir, 'package.json'), JSON.stringify({
        private: true, dependencies: { [manifest.name]: 'link:' + pluginRoot },
        dsh: { profile: { bundles: [manifest.name] } },
      }))
    }
    const profile = boot.loadProfileDirectory('dsh', dir, installAnchor)
    assert.deepEqual(profile.skippedBundles, [])
    const layer = profile.layers.find(item => item.packageName === manifest.name)
    const entries = layer?.patches.flatMap(patch => patch.insert ?? []).filter(entry => entry.name === manifest.name)
    assert.equal(entries?.length, 1, 'DSH must load the plugin exactly once from its bundle patch')
    assert.equal(await realpath(layer.packageDir), await realpath(pluginRoot))
    const extraChecks = []
    let config = entries[0].config
    if (dshHosts[runtime].ptc) {
      // The CLI's --dump-config lists unmerged layers. Check the actual merge,
      // including an override in the user layer, without writing to a profile.
      const userPatch = { id: 'ensp-fusion', config: { timeoutMs: 173421 } }
      const merged = boot.composeEntries([...profile.layers.map(item => item.patches), profile.patches, [userPatch]])
      const active = merged.filter(entry => entry.name === manifest.name)
      assert.equal(active.length, 1, 'user patch must target a single installed plugin')
      assert.equal(active[0].config.timeoutMs, userPatch.config.timeoutMs)
      config = active[0].config
      extraChecks.push('host composes the profile override without duplicating the plugin')
    }
    const resolution = await boot.createRuntimeResolution({ installAnchor, home, profile })
    fibers.push(await ctx.plugin(boot.PluginPackages, { resolution }))
    const fromPlugin = createRequire(join(pluginRoot, 'index.js'))
    const peers = {}
    for (const name of ['dsh-tools', 'schemastery']) {
      const id = '@deepseek-ai/' + name
      const resolved = fromPlugin.resolve(id + '/package.json')
      assert.equal(await realpath(resolved), await realpath(join(modules, id, 'package.json')), `host must provide ${id}`)
      peers[id] = JSON.parse(await readFile(resolved, 'utf8')).version
    }
    assert.equal(peers['@deepseek-ai/dsh-tools'], runtime)
    const plugin = await import(pathToFileURL(join(pluginRoot, 'index.js')).href)
    fibers.push(await ctx.plugin(SessionDataService))
    fibers.push(await ctx.plugin(SessionProjectionRegistry, {}))
    fibers.push(await ctx.plugin(SystemPrompt, {}))
    fibers.push(await ctx.plugin(ToolsService))
    fibers.push(await ctx.plugin(SkillRegistry, {}))
    assert.equal(entries[0].id, plugin.name)
    const mounted = await ctx.plugin(plugin, plugin.Config(config))
    fibers.push(mounted)
    let disposeRoot = ctx.tools.setRoot(new NativeToolRegistry())
    let ptcVerified = false
    try {
      assert.equal(ctx.tools.getAll().length, 19)
      const skills = await ctx.skills.list({ cwd })
      assert.deepEqual(skills.map(s => s.name).sort(), ['ensp-automation', 'ensp-fusion', 'ensp-topology-drawing'])
      for (const skill of skills) assert.ok((await ctx.skills.get(skill.name, { cwd })).content)
      const prompt = await ctx.systemPrompt.assemble()
      assert.equal(prompt.tools.length, 19)
      assert.match(prompt.sections.find(section => section.name === 'ensp:automation').text, /ensp_ref.*action:"commands"/u)
      const call = async (name, parameters, signal = new AbortController().signal) => (await ctx.tools.execute({
        calls: [{ type: 'tool_call', id: 'host-check', name, arguments: JSON.stringify(parameters) }],
        signal,
        agent: { session: { header: { cwd } } },
      })).results[0].result
      const scenarios = await call('ensp_scenarios', { query: 'ospf' })
      assert.equal(scenarios.isError, false)
      assert.equal(JSON.parse(scenarios.value.data).total, 50)
      assert.deepEqual(JSON.parse(scenarios.content[0].text), scenarios.value)
      const reference = await call('ensp_ref', { action: 'commands', query: 'OSPF 单区域', model: 'AR2220', firmware: 'V200R003C00' })
      assert.equal(reference.isError, false, JSON.stringify(reference))
      assert.equal(reference.value.matches[0].id, 'ospf-single')
      assert.deepEqual(JSON.parse(reference.content[0].text), reference.value)
      const built = await call('ensp_build', { output_path: 'host.topo', devices: [{ name: 'R1', model: 'AR2220' }] })
      assert.equal(built.isError, false)
      assert.equal(built.value.ok, true)
      const scenarioBuilt = await call('ensp_build', { output_path: 'scenario.topo', scenario_id: 'ospf-single' })
      assert.equal(scenarioBuilt.isError, false)
      const scenarioData = JSON.parse(scenarioBuilt.value.data)
      assert.equal(scenarioData.summary.devices, 3)
      assert.equal(scenarioData.cli_plan.dry_run, true)
      assert.equal((await call('ensp_cli', scenarioData.cli_plan)).isError, false)
      const badBatch = await call('ensp_cli', {
        dry_run: true, devices: [{ port: 2000, dry_run: true, commands: ['display version'] }],
      })
      assert.equal(badBatch.isError, true, 'misplaced device-level dry_run must fail before dispatch')
      const invalidCommands = await call('ensp_cli', {
        port: 2000, dry_run: true, commands: [{ cmd: 'display version', expct: 'VRP' }],
      })
      assert.equal(invalidCommands.isError, true, 'misspelled assertions cannot be ignored')
      const topo = await call('ensp_topo', { action: 'list', topology_path: 'host.topo' })
      assert.equal(topo.isError, false)
      assert.ok(topo.content[0].text.includes('R1'))
      const original = await readFile(join(cwd, 'host.topo'))
      const inPlace = await call('ensp_topo', {
        topology_path: 'host.topo', action: 'rename', renames: [{ from: 'R1', to: 'R2' }],
        out_path: 'host.topo', allow_overwrite: true,
      })
      assert.equal(inPlace.isError, true)
      assert.deepEqual(await readFile(join(cwd, 'host.topo')), original, 'source topology must stay intact')
      const drawing = await call('ensp_topo', { action: 'layout-apply', topology_path: 'scenario.topo', out_path: 'drawing.topo' })
      assert.equal(drawing.isError, false)
      const inspected = await call('ensp_topo', { action: 'layout-inspect', topology_path: 'drawing.topo' })
      assert.equal(inspected.value.layout.semanticHash, drawing.value.layout.semanticHash)
      assert.equal(inspected.value.layout.before.count, drawing.value.layout.after.count)
      const failed = await call('ensp_project', { action: 'inspect', topology_path: 'host.topo' })
      assert.equal(failed.isError, true)
      assert.equal(failed.value, undefined)
      assert.equal(JSON.parse(failed.content[0].text).devices[0].state, 'missing')
      const failureEvidence = JSON.parse(failed.content[0].text)
      assert.ok(failed.error.message.includes(failureEvidence.execution.operation_id))
      await writeFile(join(cwd, 'failure-session.jsonl'), JSON.stringify({ type: 'tool/ptc-dispatch', data: {
        subCallId: failureEvidence.execution.call_id, name: 'ensp_project', isError: true, content: failed.content,
      } }) + '\n')
      for (const selector of [{ operation_id: failureEvidence.execution.operation_id }, { call_id: failureEvidence.execution.call_id }]) {
        const destination = Object.keys(selector)[0] + '.json'
        const exported = await call('ensp_logexport', { source: 'failure-session.jsonl', destination, ...selector })
        assert.equal(exported.isError, false, JSON.stringify(exported))
        assert.equal(exported.value.structuredResults, 1)
        const artifact = JSON.parse(await readFile(join(cwd, destination), 'utf8'))
        assert.deepEqual(artifact.results[0].result, failureEvidence)
        assert.equal(artifact.results[0].isError, true)
      }
      assert.equal((await call('ensp_build', { output_path: 'invalid.topo' })).isError, true)
      await assert.rejects(access(join(cwd, 'invalid.topo')), { code: 'ENOENT' })
      // Pure file evidence exercises the actual installed host's output boundary.
      await writeFile(join(cwd, 'diagnostic.topo'), '<topo><dev id="sw" name="SW1" model="S5700" com_port="8101"/></topo>')
      await mkdir(join(cwd, 'Log'))
      for (const category of ['Conserver', 'VBoxServer']) await writeFile(join(cwd, 'Log', category + '_2026-11-19.log'), 'clean sample')
      const diagnosticArgs = { topology_path: 'diagnostic.topo', device: 'SW1', native_log_root: cwd }
      const clean = await call('ensp_console_diagnose', diagnosticArgs)
      assert.equal(clean.isError, false, JSON.stringify(clean))
      assert.equal(clean.value.sources.length, 2)
      await writeFile(join(cwd, 'Log', 'Conserver_2026-11-19.log'), 'Failed to put vrpcfg.zip.')
      const diagnosed = await call('ensp_console_diagnose', diagnosticArgs)
      assert.equal(diagnosed.isError, true)
      assert.equal(JSON.parse(diagnosed.content[0].text).findingCounts.PROJECT_SYNC_FAILURE, 1)
      const invalidGui = await call('ensp_gui', { steps: [{ op: 'key', key: 'enter', ensp: true }, { op: 'screen' }] })
      assert.equal(invalidGui.isError, true)
      const guiError = JSON.parse(invalidGui.content[0].text)
      assert.equal(guiError.execution.may_have_applied, false)
      // Actual root registry and plugin, talking only to this isolated loopback peer.
      const cancel = new AbortController(), sockets = new Set(), sent = []
      const peer = createServer(socket => {
        sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket))
        let buffer = ''
        socket.on('data', chunk => {
          buffer += chunk
          while (buffer.includes('\r')) {
            const end = buffer.indexOf('\r'), line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
            sent.push(line)
            if (!line) socket.write('<Offline>')
            else cancel.abort(new Error('Host verification cancellation'))
          }
        })
      })
      try {
        peer.listen(0, '127.0.0.1'); await once(peer, 'listening')
        const cancelled = await call('ensp_cli', { port: peer.address().port, commands: ['display version', 'display clock'], save: false }, cancel.signal)
        assert.equal(cancelled.isError, true); assert.equal(cancelled.error.info.code, 'ABORTED', JSON.stringify(cancelled))
        assert.equal(JSON.parse(cancelled.content[0].text).execution.status, 'unconfirmed')
        assert.deepEqual(sent, ['', 'display version'])
      } finally { for (const socket of sockets) socket.destroy(); await new Promise(resolve => peer.close(resolve)) }
      const initialCwd = join(cwd, 'original')
      await mkdir(initialCwd)
      await writeFile(join(cwd, 'active.txt'), 'active project')
      await writeFile(join(initialCwd, 'active.txt'), 'old project')
      ctx.provide('workingDirectory', { get: () => cwd, ensure: async () => cwd })
      const switched = (await ctx.tools.execute({
        calls: [{ type: 'tool_call', id: 'switch-check', name: 'ensp_ref', arguments: '{"path":"active.txt"}' }],
        signal: new AbortController().signal, agent: { session: { header: { cwd: initialCwd } } },
      })).results[0].result
      assert.equal(switched.value?.preview, 'active project', JSON.stringify(switched))
      extraChecks.push('active DSH workspace overrides the initial session directory')
      if (dshHosts[runtime].ptc) {
        const events = []
        const id = 'host-early-error'
        const invalid = await ctx.tools.execute({
          calls: [{ type: 'tool_call', id, name: 'ensp_build', arguments: '{"output_path":42}' }],
          signal: new AbortController().signal, log: { turn: 1, step: 1 },
          agent: { session: { header: { cwd }, append(type, data) { return { seq: events.push({ type, data }) } } } },
        })
        assert.equal(invalid.results[0].result.isError, true)
        await writeFile(join(cwd, 'native.jsonl'), events.map(row => JSON.stringify(row)).join('\n') + '\n')
        const exported = await call('ensp_logexport', { source: 'native.jsonl', destination: 'native.json', call_id: id })
        assert.equal(exported.isError, false, JSON.stringify(exported))
        const evidence = JSON.parse(await readFile(join(cwd, 'native.json'), 'utf8'))
        assert.equal(evidence.matchedRecords, 2)
        assert.equal(evidence.structuredResults, 0)
        assert.equal(evidence.results.length, 1)
        assert.equal(evidence.results[0].result, null)
        assert.equal(evidence.results[0].isError, true)
        assert.equal(evidence.results[0].call_id, id)
        extraChecks.push('native pre-dispatch failure exported without a synthetic result')
        const names = ctx.tools.getAll().map(tool => tool.name).sort()
        disposeRoot()
        disposeRoot = undefined
        const { ToolStep } = await import(pathToFileURL(join(modules, '@deepseek-ai/dsh-tools/lib/pipeline.js')).href)
        const failedCall = await verifyPtc(ctx, host, ToolStep, cwd, initialCwd, names)
        disposeRoot = ctx.tools.setRoot(new NativeToolRegistry())
        await checkPtcExport(call, cwd, failedCall)
        ptcVerified = true
        extraChecks.push('PTC registry declares all 19 signatures', 'PTC binding dispatch with an in-memory driver',
          'PTC failed subcall export uses the exact host-generated ID')
      }
      await mounted.dispose()
      assert.equal(ctx.tools.getAll().length, 0)
      assert.equal((await ctx.skills.list({ cwd })).length, 0)
      assert.ok(!(await ctx.systemPrompt.assemble()).sections.some(s => s.name === 'ensp:automation'))
      return {
        ok: true, version: manifest.version, pluginRoot, runtime, compatibility, peers,
        profile_source: installedHome ? 'cli-install' : 'linked',
        ptc_registry_verified: ptcVerified,
        checks: [
          'host compatibility without exemptions', 'verified DSH compatibility boundaries', 'prior manifest boundaries',
          'disposable profile loaded bundle patch', 'SDK peers resolved from host', '19 tools registered',
          '3 skills registered and loaded', 'system prompt assembled', 'native root registry scenario/build/topology calls',
          'native root registry offline VRP lookup', 'blueprint generation and addressing-only CLI preview',
          'device-level dry_run rejected', 'misspelled command assertion rejected', 'in-place topology edits rejected',
          'ok:false propagated as host error with evidence', 'invalid arguments rejected before writing',
          'diagnostic lossless output and failure evidence', 'GUI preflight error preserves structured no-input evidence',
          'native root registry cancellation retains unconfirmed evidence without sending next command', ...extraChecks, 'plugin unload cleanup',
        ],
        evidence_export_verified: { exact_operation_id: true, exact_call_id: true, failure_body_preserved: true, operation_id_in_outer_error: true },
        limits: ['Isolated host services; does not open or modify a user profile.', 'Does not call a model, open eNSP, or certify device business.'],
      }
    } finally { if (typeof disposeRoot === 'function') disposeRoot(); else disposeRoot?.dispose?.() }
  } finally {
    try { for (const fiber of fibers.reverse()) await fiber.dispose() }
    finally { await scratch.dispose() }
  }
}

async function main() {
  if (args.includes('--help')) {
    console.log('Usage: npm run check:dsh -- [--app <DeepSeek Harness.exe>] [--plugin-root <installed plugin directory>] [--output <report.json>]\nRead-only isolated check using installed desktop host modules. Does not modify profiles.')
    return
  }
  const output = resolve(option('--output') ?? join(tmpdir(), 'dsh-ensp-fusion', 'dsh-host-check.json'))
  const modules = option('--host-modules')
  if (modules) {
    let report
    try { report = { timestamp: new Date().toISOString(), verification_level: 'host-modules', electron_launch_verified: false, runtime_session_verified: false, ...await verify(resolve(modules)) } }
    catch (error) { report = { ok: false, error: error.stack }; process.exitCode = 1 }
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, JSON.stringify(report, null, 2) + '\n')
    return
  }
  const app = resolve(option('--app') ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'))
  await access(app)
  let hostModules = join(dirname(app), 'resources', 'app', 'dsh', 'node_modules')
  try { await access(join(hostModules, '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')) }
  catch { hostModules = join(dirname(app), 'resources', 'app.asar', 'dsh', 'node_modules') }
  const temp = await mkdtemp(join(tmpdir(), 'ensp-host-report-'))
  try {
    const reportPath = join(temp, 'result.json')
    const child = spawnSync(app, ['--expose-internals', fileURLToPath(import.meta.url), '--host-modules', hostModules, '--plugin-root', resolve(option('--plugin-root') ?? root), '--output', reportPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...(process.platform === 'win32' ? { __COMPAT_LAYER: 'RunAsInvoker' } : {}) }, encoding: 'utf8', windowsHide: true, timeout: 30000,
    })
    if (child.error) {
      const report = { ok: false, verification_level: 'electron-as-node', electron_launch_verified: false, runtime_session_verified: false,
        app, hostModules, launch_context: 'isolated-as-invoker', error: child.error.code ?? child.error.message }
      await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n')
      console.log(JSON.stringify(report, null, 2)); process.exitCode = 1; return
    }
    const report = JSON.parse(await readFile(reportPath, 'utf8'))
    report.verification_level = 'electron-as-node'; report.electron_launch_verified = true; report.runtime_session_verified = false
    report.launch_context = 'isolated-as-invoker'
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify({ ...report, report: output }, null, 2))
    if (child.status !== 0 || !report.ok) process.exitCode = 1
  } finally { await rm(temp, { recursive: true, force: true }) }
}

main().catch(error => { console.error(JSON.stringify({ ok: false, error: error.message })); process.exitCode = 1 })
