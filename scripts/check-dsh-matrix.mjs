// Test the distributed bundle with a fresh installation of each host's services.
// Keep the extracted plugin outside all host node_modules to catch peer leaks.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dshHosts } from './dsh-versions.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = process.env.npm_execpath
assert.ok(npm, 'Run with npm run check:dsh:matrix')
const services = [
  'dsh-app-boot', 'dsh-tools', 'dsh-skill', 'dsh-system-prompt',
  'dsh-tool-registry-native', 'dsh-session-data', 'dsh-session-projection',
]
const { values: { offline, cli, host: selectedHost } } = parseArgs({
  options: { offline: { type: 'boolean' }, cli: { type: 'boolean' }, host: { type: 'string' } },
})
if (selectedHost !== undefined) assert.ok(Object.hasOwn(dshHosts, selectedHost), `unverified host: ${selectedHost}`)
const versions = selectedHost === undefined ? Object.keys(dshHosts) : [selectedHost]

function hostDependencies(version, { cordis, plugins, schema, ptc }) {
  return {
    ...Object.fromEntries(services.map(name => ['@deepseek-ai/' + name, version])),
    ...(ptc ? { '@deepseek-ai/dsh-tool-registry-ptc': version } : {}),
    '@deepseek-ai/cordis': cordis,
    '@deepseek-ai/cordis-plugin-group': plugins,
    '@deepseek-ai/cordis-plugin-include': plugins,
    '@deepseek-ai/cordis-plugin-loader': plugins,
    '@deepseek-ai/schemastery': schema,
  }
}

function run(cwd, command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: cli ? 900000 : 180000 })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr || result.stdout || `${command} exited with ${result.status}`)
  return result.stdout
}

// Exercise the public CLI in an isolated home, outside the host's node_modules.
// A linked test alone cannot detect changes to pnpm installation or auto-enable.
async function installBundle(modules, home, archive, pack) {
  await mkdir(home)
  const bin = join(modules, '@deepseek-ai/dsh/lib/bin.js')
  // The standalone DSH CLI invokes pnpm by name. Only expose this host's
  // local executable to the CLI, even when the runner has no global pnpm.
  const env = { ...process.env, DSH_HOME: home, CI: 'true', PATH: join(modules, '.bin') + delimiter + process.env.PATH }
  const invoke = (...args) => run(home, process.execPath, [bin, ...args], env)
  invoke('plugin', '--profile', 'verify', 'add', archive, '--ignore-scripts', ...(offline ? ['--offline'] : []))
  const profile = join(home, 'profiles', 'verify')
  const manifest = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  assert.ok(manifest.dependencies?.[pack.name], 'CLI must install the package in the temporary profile')
  assert.deepEqual(manifest.dsh.profile.bundles.filter(name => name === pack.name), [pack.name])
  const config = invoke('--profile', 'verify', '--dump-config')
  assert.equal(config.match(/^\s*name: ['"]?dsh-ensp-fusion['"]?\s*$/gmu)?.length, 1, 'CLI must compose exactly one plugin entry')
  return join(profile, 'node_modules', pack.name)
}

const temp = await mkdtemp(join(tmpdir(), 'ensp-dsh-matrix-'))
try {
  const [pack] = JSON.parse(run(root, process.execPath, [npm, 'pack', '--ignore-scripts', '--json', '--pack-destination', temp]))
  if (!cli) run(temp, 'tar', ['-xf', pack.filename])
  for (const version of versions) {
    const host = dshHosts[version]
    console.log(`Installing DSH ${version} ${cli ? 'CLI' : 'services'}`)
    const dir = join(temp, version)
    await mkdir(dir)
    const dependencies = cli ? { '@deepseek-ai/dsh': version, pnpm: '11.22.0' } : hostDependencies(version, host)
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'ensp-test-host', private: true, version, dependencies }))
    const install = [npm, 'install', '--prefix', '.', '--ignore-scripts', '--no-audit', '--no-fund']
    try {
      run(dir, process.execPath, [...install, offline ? '--offline' : '--prefer-offline'])
    } catch (error) {
      // A warm cache can predate a new DSH or Cordis release. Refresh once
      // only for stale version metadata, never for an explicit offline run.
      if (offline || !/\bETARGET\b/u.test(error.message)) throw error
      console.log('Refreshing npm version metadata for DSH ' + version)
      run(dir, process.execPath, [...install, '--prefer-online'])
    }
    const modules = join(dir, 'node_modules')
    const home = join(temp, 'home-' + version)
    const plugin = cli ? await installBundle(modules, home, join(temp, pack.filename), pack) : join(temp, 'package')
    const output = join(dir, 'report.json')
    const result = spawnSync(process.execPath, [
      '--expose-internals', join(root, 'scripts/check-dsh-host.mjs'),
      '--host-modules', modules, '--plugin-root', plugin, '--output', output,
      ...(cli ? ['--test-profile-home', home] : []),
    ], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000 })
    if (result.error) throw result.error
    const report = JSON.parse(await readFile(output, 'utf8').catch(error => {
      if (error.code === 'ENOENT' && result.stderr) throw Error(result.stderr)
      throw error
    }))
    assert.ok(result.status === 0 && report.ok, `DSH ${version}: ${report.error || result.stderr || result.status}`)
    assert.equal(report.runtime, version)
    assert.equal(report.profile_source, cli ? 'cli-install' : 'linked')
    assert.equal(report.ptc_registry_verified, Boolean(host.ptc), `DSH ${version}: unexpected PTC coverage`)
    // Full CLI installs can select a newer compatible stable patch via npm.
    if (!cli) assert.equal(report.peers['@deepseek-ai/schemastery'], host.schema)
    assert.equal(report.version, pack.version)
    console.log(`PASS ${pack.name}@${pack.version} / DSH ${version} ${cli ? 'CLI' : 'services'} / schemastery ${report.peers['@deepseek-ai/schemastery']} / ${report.checks.length} checks`)
  }
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 3 })
}
